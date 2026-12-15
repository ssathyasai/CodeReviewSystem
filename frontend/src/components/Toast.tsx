import React, { createContext, useCallback, useContext, useState } from 'react';
import { CheckCircle2, AlertCircle, Info, AlertTriangle, X } from 'lucide-react';

export type ToastVariant = 'success' | 'error' | 'info' | 'warning';

interface ToastItem {
  id: string;
  title: string;
  message?: string;
  variant: ToastVariant;
}

interface ToastContextValue {
  showToast: (variant: ToastVariant, title: string, message?: string) => void;
}

const ToastContext = createContext<ToastContextValue>({
  showToast: () => {},
});

export const useToast = () => useContext(ToastContext);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (variant: ToastVariant, title: string, message?: string) => {
      const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, title, message, variant }]);
      window.setTimeout(() => dismiss(id), 4500);
    },
    [dismiss]
  );

  const styles: Record<ToastVariant, { icon: React.ReactNode; border: string; bg: string }> = {
    success: {
      icon: <CheckCircle2 className="w-4 h-4 text-[#16A34A] shrink-0" />,
      border: 'border-emerald-200',
      bg: 'bg-white',
    },
    error: {
      icon: <AlertCircle className="w-4 h-4 text-[#DC2626] shrink-0" />,
      border: 'border-red-200',
      bg: 'bg-white',
    },
    warning: {
      icon: <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0" />,
      border: 'border-amber-200',
      bg: 'bg-white',
    },
    info: {
      icon: <Info className="w-4 h-4 text-[#2563EB] shrink-0" />,
      border: 'border-blue-200',
      bg: 'bg-white',
    },
  };

  return (
    <ToastContext.Provider value={{ showToast }}>
      {children}
      <div
        aria-live="polite"
        aria-label="Notifications"
        className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0"
      >
        {toasts.map((t) => {
          const s = styles[t.variant];
          return (
            <div
              key={t.id}
              role="status"
              className={`pointer-events-auto flex items-start gap-2.5 p-3 rounded-lg border shadow-md ${s.bg} ${s.border}`}
            >
              <div className="mt-0.5">{s.icon}</div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-[#0F172A]">{t.title}</p>
                {t.message && <p className="text-xs text-[#64748B] mt-0.5 leading-snug">{t.message}</p>}
              </div>
              <button
                type="button"
                onClick={() => dismiss(t.id)}
                className="p-0.5 rounded text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 cursor-pointer"
                aria-label="Dismiss notification"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
};
