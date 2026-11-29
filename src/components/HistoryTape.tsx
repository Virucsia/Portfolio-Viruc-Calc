import React from 'react';
import type { HistoryEntry } from '../utils/calculatorEngine';

interface HistoryTapeProps {
  isOpen: boolean;
  entries: HistoryEntry[];
  onClose: () => void;
  onSelectResult: (rawResult: string) => void;
  onClearHistory: () => void;
}

export const HistoryTape: React.FC<HistoryTapeProps> = ({
  isOpen,
  entries,
  onClose,
  onSelectResult,
  onClearHistory,
}) => {
  return (
    <div
      aria-hidden={!isOpen}
      className={`fixed inset-0 z-40 flex flex-col justify-start transition-opacity duration-200 ${
        isOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
      }`}
    >
      {/* Dimmed tap-to-close backdrop */}
      <div
        onClick={onClose}
        className="absolute inset-0 bg-[#08030E]/75 backdrop-blur-sm"
      />

      {/* Slide-down sheet */}
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Calculation History"
        style={{
          paddingTop: 'calc(env(safe-area-inset-top, 0px) + 8px)',
          paddingLeft: 'env(safe-area-inset-left, 0px)',
          paddingRight: 'env(safe-area-inset-right, 0px)',
          transform: isOpen ? 'translateY(0)' : 'translateY(-100%)',
          transition: 'transform 220ms cubic-bezier(0.16, 1, 0.3, 1)',
        }}
        className="relative z-10 mx-auto w-full max-w-[430px] landscape:max-w-[600px] rounded-b-3xl bg-[#180E2B] border-b border-[#3F2A68] shadow-2xl flex flex-col max-h-[76dvh]"
      >
        {/* Top bar */}
        <div className="flex items-center justify-between px-5 pb-3 border-b border-[#3F2A68]/80">
          <button
            type="button"
            onClick={onClearHistory}
            disabled={entries.length === 0}
            className="min-h-[44px] min-w-[44px] flex items-center text-[15px] font-medium text-[#C4B5FD] disabled:text-[#4A3570] disabled:cursor-default active:opacity-60 transition-opacity cursor-pointer"
          >
            Clear
          </button>

          <h2 className="text-[16px] font-semibold text-white tracking-tight">
            History
          </h2>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] min-w-[44px] flex items-center justify-end text-[15px] font-semibold text-[#C084FC] active:opacity-60 transition-opacity cursor-pointer"
          >
            Done
          </button>
        </div>

        {/* History list */}
        <div className="history-scroll overflow-y-auto px-5 py-2 flex-1">
          {entries.length === 0 ? (
            <div className="py-12 text-center">
              <p className="text-[15px] text-[#C4B5FD]">No calculations yet</p>
              <p className="mt-1 text-[13px] text-[#A78BFA]">
                Completed calculations appear here
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[#3F2A68]/60">
              {entries.map((entry) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => onSelectResult(entry.rawResult)}
                    className="w-full py-3.5 text-right active:bg-[#3F2A68]/60 hover:bg-[#251742] rounded-xl px-2 -mx-2 transition-colors cursor-pointer"
                  >
                    <div className="text-[14px] text-[#C4B5FD] tabular-nums truncate">
                      {entry.expression}
                    </div>
                    <div className="mt-0.5 text-[24px] font-normal text-white tabular-nums truncate">
                      = {entry.result}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Subtle grab handle */}
        <div className="py-2.5 flex justify-center">
          <div className="w-10 h-1 rounded-full bg-[#3F2A68]" />
        </div>
      </div>
    </div>
  );
};
