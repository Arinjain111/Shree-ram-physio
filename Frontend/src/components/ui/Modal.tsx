import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { ModalProps } from '@/types/ui.types';
import { 
  ExclamationTriangleIcon, 
  InformationCircleIcon, 
  QuestionMarkCircleIcon,
  XCircleIcon 
} from '@heroicons/react/24/outline';

export type { ModalProps };

const Modal = ({
  isOpen,
  title,
  message,
  type = 'info',
  confirmText = 'OK',
  cancelText = 'Cancel',
  onConfirm,
  onCancel,
}: ModalProps) => {
  const modalRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      }
    };

    if (isOpen) {
      document.addEventListener('keydown', handleEscape);
      document.body.style.overflow = 'hidden';
    }

    return () => {
      document.removeEventListener('keydown', handleEscape);
      document.body.style.overflow = 'unset';
    };
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  const getIcon = () => {
    switch (type) {
      case 'danger':
        return (
          <div className="w-11 h-11 shrink-0 flex items-center justify-center rounded-2xl bg-rose-50 border border-rose-100 text-rose-600 shadow-2xs">
            <XCircleIcon className="w-6 h-6" />
          </div>
        );
      case 'confirm':
        return (
          <div className="w-11 h-11 shrink-0 flex items-center justify-center rounded-2xl bg-teal-50 border border-teal-100 text-teal-600 shadow-2xs">
            <QuestionMarkCircleIcon className="w-6 h-6" />
          </div>
        );
      case 'warning':
        return (
          <div className="w-11 h-11 shrink-0 flex items-center justify-center rounded-2xl bg-amber-50 border border-amber-100 text-amber-600 shadow-2xs">
            <ExclamationTriangleIcon className="w-6 h-6" />
          </div>
        );
      default:
        return (
          <div className="w-11 h-11 shrink-0 flex items-center justify-center rounded-2xl bg-indigo-50 border border-indigo-100 text-indigo-600 shadow-2xs">
            <InformationCircleIcon className="w-6 h-6" />
          </div>
        );
    }
  };

  const renderMessageContent = (msg: string) => {
    if (!msg.includes('\n')) {
      return (
        <p className="text-sm text-slate-600 leading-relaxed text-left wrap-break-words">
          {msg}
        </p>
      );
    }

    const rawLines = msg.split('\n').map(l => l.trim()).filter(l => l.length > 0);
    if (rawLines.length === 0) return null;

    const hasHeader = rawLines[0].endsWith(':') || rawLines[0].toLowerCase().includes('please fix') || rawLines[0].toLowerCase().includes('following');
    const headerText = hasHeader ? rawLines[0] : null;
    const itemLines = hasHeader ? rawLines.slice(1) : rawLines;

    return (
      <div className="text-left space-y-3">
        {headerText && (
          <p className="text-sm font-semibold text-slate-700">
            {headerText}
          </p>
        )}

        <ul className="space-y-2 pl-1">
          {itemLines.map((line, idx) => {
            const isBullet = line.startsWith('- ') || line.startsWith('* ');
            const content = isBullet ? line.substring(2).trim() : line;
            const cleanText = content.includes(': ') && !isBullet 
              ? content.substring(content.indexOf(': ') + 2).trim() 
              : content;

            return (
              <li key={idx} className="flex items-start gap-2.5 text-sm text-slate-600">
                <span className={`w-1.5 h-1.5 rounded-full mt-2 shrink-0 ${
                  type === 'danger' ? 'bg-rose-500' : type === 'warning' ? 'bg-amber-500' : 'bg-indigo-500'
                }`} />
                <span className="leading-relaxed wrap-break-words">{cleanText}</span>
              </li>
            );
          })}
        </ul>
      </div>
    );
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 animate-in fade-in duration-150" aria-labelledby="modal-title" role="dialog" aria-modal="true">
      <div 
        ref={modalRef}
        className="relative bg-white rounded-3xl shadow-2xl border border-slate-200 w-full max-w-xl overflow-hidden animate-in zoom-in-95 duration-150"
      >
        {/* Modal Header & Content */}
        <div className="p-7">
          <div className="flex items-start gap-4 mb-4">
            {getIcon()}
            <div className="flex-1 min-w-0 pt-1">
              <h3 className="text-xl font-bold text-slate-900 leading-tight text-left" id="modal-title">
                {title}
              </h3>
            </div>
          </div>

          <div className="mt-4">
            {renderMessageContent(message)}
          </div>
        </div>

        {/* Modal Footer Actions */}
        <div className="px-7 py-4 bg-slate-50/80 border-t border-slate-100 flex items-center justify-end gap-3">
          {type !== 'info' && (
            <button
              type="button"
              className="px-5 py-2.5 text-sm font-semibold text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-xl transition-colors shadow-2xs"
              onClick={onCancel}
            >
              {cancelText}
            </button>
          )}
          <button
            type="button"
            className={`px-5 py-2 text-xs font-bold text-white rounded-xl transition-all shadow-sm ${
              type === 'danger' ? 'bg-rose-600 hover:bg-rose-500 shadow-rose-600/20' : 
              type === 'warning' ? 'bg-amber-600 hover:bg-amber-500 shadow-amber-600/20' :
              type === 'confirm' ? 'bg-teal-600 hover:bg-teal-500 shadow-teal-600/20' :
              'bg-indigo-600 hover:bg-indigo-500 shadow-indigo-600/20'
            }`}
            onClick={onConfirm}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default Modal;
