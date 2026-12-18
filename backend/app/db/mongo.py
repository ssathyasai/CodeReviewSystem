import json
import logging
import threading
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional
import pymongo
from pymongo.errors import ConnectionFailure, ServerSelectionTimeoutError

from backend.app.config import settings

logger = logging.getLogger("codereview.db")

class LocalCollectionFallback:
    """Thread-safe JSON-persisted fallback for MongoDB collections."""
    def __init__(self, name: str, storage_file: Path):
        self.name = name
        self.storage_file = storage_file
        self._lock = threading.RLock()
        self._docs: List[Dict[str, Any]] = []
        self._load()

    def _load(self):
        with self._lock:
            if self.storage_file.exists():
                try:
                    with open(self.storage_file, "r", encoding="utf-8") as f:
                        self._docs = json.load(f)
                except Exception as e:
                    logger.warning(f"Failed to read local store for {self.name}: {e}")
                    self._docs = []
            else:
                self._docs = []

    def _save(self):
        with self._lock:
            try:
                self.storage_file.parent.mkdir(parents=True, exist_ok=True)
                with open(self.storage_file, "w", encoding="utf-8") as f:
                    json.dump(self._docs, f, default=str, indent=2)
            except Exception as e:
                logger.error(f"Failed to save local store for {self.name}: {e}")

    def _match(self, doc: Dict[str, Any], query: Dict[str, Any]) -> bool:
        if not query:
            return True
        for k, v in query.items():
            if k == "$or" and isinstance(v, list):
                if not any(self._match(doc, q) for q in v):
                    return False
                continue
            if k == "$and" and isinstance(v, list):
                if not all(self._match(doc, q) for q in v):
                    return False
                continue
            
            doc_val = doc.get(k)
            if isinstance(v, dict):
                for op, op_val in v.items():
                    if op == "$eq" and doc_val != op_val:
                        return False
                    elif op == "$ne" and doc_val == op_val:
                        return False
                    elif op == "$in" and (doc_val not in op_val if isinstance(op_val, list) else True):
                        return False
                    elif op == "$nin" and (doc_val in op_val if isinstance(op_val, list) else False):
                        return False
                    elif op == "$gt" and not (doc_val is not None and doc_val > op_val):
                        return False
                    elif op == "$gte" and not (doc_val is not None and doc_val >= op_val):
                        return False
                    elif op == "$lt" and not (doc_val is not None and doc_val < op_val):
                        return False
                    elif op == "$lte" and not (doc_val is not None and doc_val <= op_val):
                        return False
                    elif op == "$regex":
                        import re
                        pattern = re.compile(str(op_val), re.IGNORECASE)
                        if not pattern.search(str(doc_val or "")):
                            return False
            else:
                if doc_val != v:
                    return False
        return True

    def insert_one(self, doc: Dict[str, Any]):
        with self._lock:
            item = dict(doc)
            if "_id" not in item:
                item["_id"] = str(uuid.uuid4())
            self._docs.append(item)
            self._save()
            class InsertResult:
                inserted_id = item["_id"]
            return InsertResult()

    def insert_many(self, docs: List[Dict[str, Any]]):
        with self._lock:
            inserted_ids = []
            for doc in docs:
                item = dict(doc)
                if "_id" not in item:
                    item["_id"] = str(uuid.uuid4())
                self._docs.append(item)
                inserted_ids.append(item["_id"])
            self._save()
            class InsertManyResult:
                pass
            res = InsertManyResult()
            res.inserted_ids = inserted_ids
            return res

    def find_one(self, query: Optional[Dict[str, Any]] = None, projection: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
        with self._lock:
            query = query or {}
            for doc in self._docs:
                if self._match(doc, query):
                    return self._apply_projection(doc, projection)
            return None

    def find(self, query: Optional[Dict[str, Any]] = None, projection: Optional[Dict[str, Any]] = None):
        with self._lock:
            query = query or {}
            matched = [self._apply_projection(d, projection) for d in self._docs if self._match(d, query)]
            
            class Cursor:
                def __init__(self, items):
                    self.items = list(items)
                
                def sort(self, key_or_list, direction=1):
                    def _sort_key(val):
                        if val is None:
                            return ""
                        if hasattr(val, "isoformat"):
                            return val.isoformat()
                        return str(val)

                    if isinstance(key_or_list, list):
                        for k, d in reversed(key_or_list):
                            self.items.sort(key=lambda x: _sort_key(x.get(k)), reverse=(d == -1 or d == pymongo.DESCENDING))
                    elif isinstance(key_or_list, str):
                        self.items.sort(key=lambda x: _sort_key(x.get(key_or_list)), reverse=(direction == -1 or direction == pymongo.DESCENDING))
                    return self
                
                def limit(self, count: int):
                    self.items = self.items[:count]
                    return self
                
                def skip(self, count: int):
                    self.items = self.items[count:]
                    return self
                
                def __iter__(self):
                    return iter(self.items)
                
                def __list__(self):
                    return list(self.items)

            return Cursor(matched)

    def _apply_projection(self, doc: Dict[str, Any], projection: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        if not projection:
            return dict(doc)
        res = {}
        for k, v in doc.items():
            if projection.get(k, 0) == 1 or (projection.get("_id", 1) == 1 and k == "_id"):
                res[k] = v
        return res

    def count_documents(self, query: Optional[Dict[str, Any]] = None) -> int:
        with self._lock:
            query = query or {}
            return sum(1 for d in self._docs if self._match(d, query))

    def _apply_update_ops(self, doc: Dict[str, Any], update: Dict[str, Any]) -> None:
        if "$set" in update:
            for k, v in update["$set"].items():
                if "." in k:
                    parts = k.split(".")
                    target = doc
                    for part in parts[:-1]:
                        if not isinstance(target.get(part), dict):
                            target[part] = {}
                        target = target[part]
                    target[parts[-1]] = v
                else:
                    doc[k] = v
        if "$inc" in update:
            for k, v in update["$inc"].items():
                doc[k] = doc.get(k, 0) + v
        if "$push" in update:
            for k, v in update["$push"].items():
                existing = doc.get(k)
                if not isinstance(existing, list):
                    existing = []
                    doc[k] = existing
                existing.append(v)

    def update_one(self, query: Dict[str, Any], update: Dict[str, Any]):
        with self._lock:
            for i, doc in enumerate(self._docs):
                if self._match(doc, query):
                    self._apply_update_ops(self._docs[i], update)
                    self._save()
                    class UpdateResult:
                        modified_count = 1
                    return UpdateResult()
            class UpdateResult:
                modified_count = 0
            return UpdateResult()

    def update_many(self, query: Dict[str, Any], update: Dict[str, Any]):
        with self._lock:
            count = 0
            for i, doc in enumerate(self._docs):
                if self._match(doc, query):
                    self._apply_update_ops(self._docs[i], update)
                    count += 1
            if count > 0:
                self._save()
            class UpdateResult:
                modified_count = count
            return UpdateResult()

    def delete_one(self, query: Dict[str, Any]):
        with self._lock:
            for i, doc in enumerate(self._docs):
                if self._match(doc, query):
                    self._docs.pop(i)
                    self._save()
                    class DeleteResult:
                        deleted_count = 1
                    return DeleteResult()
            class DeleteResult:
                deleted_count = 0
            return DeleteResult()

    def delete_many(self, query: Dict[str, Any]):
        with self._lock:
            before = len(self._docs)
            self._docs = [d for d in self._docs if not self._match(d, query)]
            after = len(self._docs)
            if before != after:
                self._save()
            class DeleteResult:
                deleted_count = before - after
            return DeleteResult()

    def distinct(self, key: str, query: Optional[Dict[str, Any]] = None) -> List[Any]:
        with self._lock:
            query = query or {}
            vals = set()
            for doc in self._docs:
                if self._match(doc, query):
                    v = doc.get(key)
                    if v is not None:
                        if isinstance(v, list):
                            vals.update(v)
                        else:
                            vals.add(v)
            return list(vals)

    def create_index(self, keys, **kwargs):
        # Fallback index stub
        pass


class Database:
    def __init__(self):
        self.is_connected: bool = False
        self.use_fallback: bool = False
        self.client: Optional[pymongo.MongoClient] = None
        self.db: Any = None
        self._fallback_collections: Dict[str, LocalCollectionFallback] = {}
        self._connect_lock = threading.Lock()
        self.fallback_dir = settings.DATA_DIR / "local_db"
        self.fallback_dir.mkdir(parents=True, exist_ok=True)

    def connect(self):
        with self._connect_lock:
            if self.is_connected:
                return
            try:
                clean_uri = (settings.MONGODB_URI or "").strip().strip('"').strip("'").replace("\r", "").replace("\n", "").strip()
                clean_db_name = (settings.MONGODB_DB_NAME or "codereview_db").strip().strip('"').strip("'").replace("\r", "").replace("\n", "").strip()
                logger.info(f"Connecting to MongoDB database '{clean_db_name}'...")
                self.client = pymongo.MongoClient(
                    clean_uri,
                    serverSelectionTimeoutMS=3000,
                    connectTimeoutMS=3000,
                    socketTimeoutMS=5000,
                )
                # Test ping
                self.client.admin.command('ping')
                self.db = self.client[clean_db_name]
                self.is_connected = True
                self.use_fallback = False
                logger.info("Successfully connected to MongoDB!")
                threading.Thread(target=self._init_indexes, daemon=True).start()
            except (ConnectionFailure, ServerSelectionTimeoutError, Exception) as e:
                if self.client is not None:
                    try:
                        self.client.close()
                    except Exception:
                        pass
                    self.client = None
                logger.warning(f"MongoDB not reachable ({e}). Initializing high-performance local document store fallback.")
                self.is_connected = True
                self.use_fallback = True

    def _init_indexes(self):
        if not self.use_fallback and self.db is not None:
            def _safe_create(col, keys, **kwargs):
                try:
                    col.create_index(keys, **kwargs)
                except Exception as ex:
                    logger.debug(f"Index note for {col.name}: {ex}")

            try:
                # Clean up legacy unique non-sparse scan_id index if present
                try:
                    existing_scan_indexes = self.db.scans.index_information()
                    if "scan_id_1" in existing_scan_indexes and existing_scan_indexes["scan_id_1"].get("unique"):
                        self.db.scans.drop_index("scan_id_1")
                        logger.info("Dropped legacy non-sparse unique index 'scan_id_1'.")
                except Exception as drop_err:
                    logger.debug(f"Index drop note: {drop_err}")

                _safe_create(self.db.scans, [("id", pymongo.ASCENDING)], unique=True, sparse=True)
                _safe_create(self.db.scans, [("scan_id", pymongo.ASCENDING)], sparse=True)
                _safe_create(self.db.scans, [("owner_id", pymongo.ASCENDING), ("created_at", pymongo.DESCENDING)])
                _safe_create(self.db.scans, [("created_at", pymongo.DESCENDING)])
                _safe_create(self.db.findings, [("scan_id", pymongo.ASCENDING), ("severity", pymongo.ASCENDING)])
                _safe_create(self.db.findings, [("owner_id", pymongo.ASCENDING)])
                _safe_create(self.db.findings, [("rule_id", pymongo.ASCENDING)])
                _safe_create(self.db.governance_policies, [("policy_id", pymongo.ASCENDING)], unique=True)
                _safe_create(self.db.governance_events, [("owner_id", pymongo.ASCENDING), ("timestamp", pymongo.DESCENDING)])
                _safe_create(self.db.governance_events, [("timestamp", pymongo.DESCENDING)])
                _safe_create(self.db.ai_reviews, [("scan_id", pymongo.ASCENDING)])
                _safe_create(self.db.ai_reviews, [("owner_id", pymongo.ASCENDING)])
                _safe_create(self.db.audit_logs, [("timestamp", pymongo.DESCENDING)])
                _safe_create(self.db.users, [("id", pymongo.ASCENDING)], unique=True)
                _safe_create(self.db.users, [("email", pymongo.ASCENDING)], unique=True)
                _safe_create(self.db.user_settings, [("user_id", pymongo.ASCENDING)], unique=True)
                logger.info("MongoDB indexes verified.")
            except Exception as e:
                logger.warning(f"Index verification warning: {e}")

    def get_collection(self, name: str):
        if not self.is_connected:
            self.connect()

        if not self.use_fallback and self.db is not None:
            return self.db[name]
        
        if name not in self._fallback_collections:
            storage_file = self.fallback_dir / f"{name}.json"
            self._fallback_collections[name] = LocalCollectionFallback(name, storage_file)
        return self._fallback_collections[name]

    @property
    def scans(self):
        return self.get_collection("scans")

    @property
    def findings(self):
        return self.get_collection("findings")

    @property
    def projects(self):
        return self.get_collection("projects")

    @property
    def scan_jobs(self):
        return self.get_collection("scan_jobs")

    @property
    def governance_policies(self):
        return self.get_collection("governance_policies")

    @property
    def governance_events(self):
        return self.get_collection("governance_events")

    @property
    def ai_reviews(self):
        return self.get_collection("ai_reviews")

    @property
    def audit_logs(self):
        return self.get_collection("audit_logs")

    @property
    def users(self):
        return self.get_collection("users")

    @property
    def user_settings(self):
        return self.get_collection("user_settings")

    @property
    def finding_feedback(self):
        return self.get_collection("finding_feedback")


db = Database()
