import React from 'react';

interface InstallGuideModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const InstallGuideModal: React.FC<InstallGuideModalProps> = ({ isOpen, onClose }) => {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Add Virucs calc to Home Screen"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#08030E]/80 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 20px)' }}
        className="w-full max-w-[380px] rounded-3xl bg-[#180E2B] border border-[#3F2A68] p-6 text-white shadow-2xl"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-[18px] font-semibold tracking-tight">Install Virucs calc</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close install instructions"
            className="min-h-[44px] min-w-[44px] -mr-2 flex items-center justify-center text-[#C4B5FD] hover:text-white cursor-pointer"
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <path d="M18 6L6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <p className="mt-2 text-[14px] text-[#EDE9FE] leading-relaxed">
          Add Virucs calc to your Home Screen for full-screen standalone launch and 100% offline access.
        </p>

        <ol className="mt-5 space-y-4 text-[14px] text-white">
          <li className="flex items-center gap-3.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#3F2A68] text-[#C084FC]">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3v12" />
                <path d="M8 7l4-4 4 4" />
                <path d="M4 13v6a2 2 0 002 2h12a2 2 0 002-2v-6" />
              </svg>
            </span>
            <span>
              Tap the <strong className="font-semibold">Share</strong> button in Safari&apos;s bottom bar.
            </span>
          </li>

          <li className="flex items-center gap-3.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#3F2A68] text-[#C084FC]">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="4" />
                <path d="M12 8v8M8 12h8" />
              </svg>
            </span>
            <span>
              Scroll down and tap <strong className="font-semibold">Add to Home Screen</strong>.
            </span>
          </li>
        </ol>

        <button
          type="button"
          onClick={onClose}
          className="mt-6 w-full min-h-[46px] rounded-2xl bg-[#9333EA] active:bg-[#7E22CE] text-[15px] font-semibold text-white transition-colors cursor-pointer"
        >
          Got It
        </button>
      </div>
    </div>
  );
};
