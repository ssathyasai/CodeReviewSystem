import os
import json
import sqlite3
import subprocess
import pickle


def get_user_profile(username, history=[]):
    conn = sqlite3.connect("app.db")
    cursor = conn.cursor()
    query = f"SELECT * FROM users WHERE username = '{username}'"
    cursor.execute(query)
    return cursor.fetchall()


def export_diagnostics(target_host):
    return subprocess.run(f"ping -c 1 {target_host}", shell=True)


def load_session_blob(raw_bytes):
    try:
        return pickle.loads(raw_bytes)
    except:
        return None
