import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalcButton } from './components/CalcButton';
import { HistoryTape } from './components/HistoryTape';
import { InstallGuideModal } from './components/InstallGuideModal';
import { SecretRoom } from './components/SecretRoom';
import { usePWAInstall } from './hooks/usePWAInstall';
import {
  type AngleUnit,
  type HistoryEntry,
  type Operator,
  type Token,
  type UnaryFn,
  appendDecimalToRaw,
  appendDigitToRaw,
  applyUnaryFunction,
  cleanFloat,
  evaluateTokens,
  formatDisplayValue,
  numberToRawString,
  tokensToExpressionString,
} from './utils/calculatorEngine';

const HISTORY_STORAGE_KEY = 'calc_history_v1';
const MAX_HISTORY_ITEMS = 100;
const RAW_SECRET_TRIGGER = (import.meta.env.VITE_SECRET_TRIGGER ?? '123456=').trim() || '123456=';
const SECRET_TRIGGER_INPUT = RAW_SECRET_TRIGGER.endsWith('=')
  ? RAW_SECRET_TRIGGER.slice(0, -1) || '123456'
  : RAW_SECRET_TRIGGER;
const SECRET_ROOM_ID = import.meta.env.VITE_SECRET_ROOM?.trim() || 'demo-room';

function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveHistory(entries: HistoryEntry[]) {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_HISTORY_ITEMS)));
  } catch {
    // Ignore storage quota issues gracefully
  }
}

export default function App() {
  const [tokens, setTokens] = useState<Token[]>([]);
  const [currentRaw, setCurrentRaw] = useState<string>('0');
  const [overwriteOnNextDigit, setOverwriteOnNextDigit] = useState<boolean>(true);
  const [awaitingOperand, setAwaitingOperand] = useState<boolean>(false);
  const [justEvaluated, setJustEvaluated] = useState<boolean>(false);
  const [completedExpression, setCompletedExpression] = useState<string>('');
  const [unaryPreviewLabel, setUnaryPreviewLabel] = useState<string | null>(null);
  const [lastBinaryOp, setLastBinaryOp] = useState<{
    op: Operator;
    operand: number;
    operandDisplay: string;
  } | null>(null);

  const [isScientific, setIsScientific] = useState<boolean>(false);
  const [angleUnit, setAngleUnit] = useState<AngleUnit>('DEG');
  const [isHistoryOpen, setIsHistoryOpen] = useState<boolean>(false);
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory());
  const [isInstallGuideOpen, setIsInstallGuideOpen] = useState<boolean>(false);
  const [isSecretRoomOpen, setIsSecretRoomOpen] = useState<boolean>(false);

  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const touchStartX = useRef<number | null>(null);

  useEffect(() => {
    saveHistory(history);
  }, [history]);

  const appendHistory = useCallback((expression: string, rawResult: string) => {
    if (!expression || rawResult === 'Error') return;
    const entry: HistoryEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      expression,
      result: formatDisplayValue(rawResult),
      rawResult,
      timestamp: Date.now(),
    };
    setHistory((prev) => [entry, ...prev].slice(0, MAX_HISTORY_ITEMS));
  }, []);

  const activeOperator: Operator | null = useMemo(() => {
    if (!awaitingOperand || tokens.length === 0) return null;
    const last = tokens[tokens.length - 1];
    return last.type === 'operator' ? last.value : null;
  }, [awaitingOperand, tokens]);

  const openParenCount = useMemo(() => {
    let count = 0;
    for (const t of tokens) {
      if (t.type === 'lparen') count++;
      else if (t.type === 'rparen') count = Math.max(0, count - 1);
    }
    return count;
  }, [tokens]);

  const isClearEntry =
    currentRaw !== '0' && !justEvaluated && !awaitingOperand && currentRaw !== 'Error';

  const handleClear = useCallback(() => {
    if (isClearEntry) {
      setCurrentRaw('0');
      setOverwriteOnNextDigit(true);
      setUnaryPreviewLabel(null);
      return;
    }
    setTokens([]);
    setCurrentRaw('0');
    setOverwriteOnNextDigit(true);
    setAwaitingOperand(false);
    setJustEvaluated(false);
    setCompletedExpression('');
    setUnaryPreviewLabel(null);
    setLastBinaryOp(null);
  }, [isClearEntry]);

  const handleDigit = useCallback(
    (digit: string) => {
      if (justEvaluated) {
        setTokens([]);
        setCompletedExpression('');
        setLastBinaryOp(null);
        setJustEvaluated(false);
      }

      if (tokens.length > 0 && tokens[tokens.length - 1].type === 'rparen') {
        setTokens((prev) => [...prev, { type: 'operator', value: '×' }]);
      }

      setUnaryPreviewLabel(null);
      setAwaitingOperand(false);
      setCurrentRaw((prev) => appendDigitToRaw(prev, digit, overwriteOnNextDigit));
      setOverwriteOnNextDigit(false);
    },
    [justEvaluated, overwriteOnNextDigit, tokens]
  );

  const handleDecimal = useCallback(() => {
    if (justEvaluated) {
      setTokens([]);
      setCompletedExpression('');
      setLastBinaryOp(null);
      setJustEvaluated(false);
    }

    if (tokens.length > 0 && tokens[tokens.length - 1].type === 'rparen') {
      setTokens((prev) => [...prev, { type: 'operator', value: '×' }]);
    }

    setUnaryPreviewLabel(null);
    setAwaitingOperand(false);
    setCurrentRaw((prev) => appendDecimalToRaw(prev, overwriteOnNextDigit));
    setOverwriteOnNextDigit(false);
  }, [justEvaluated, overwriteOnNextDigit, tokens]);

  const handleBackspace = useCallback(() => {
    if (awaitingOperand) {
      return;
    }
    if (currentRaw === 'Error') {
      setCurrentRaw('0');
      setOverwriteOnNextDigit(true);
      setJustEvaluated(false);
      setUnaryPreviewLabel(null);
      return;
    }
    setJustEvaluated(false);
    setUnaryPreviewLabel(null);
    setOverwriteOnNextDigit(false);
    setCurrentRaw((prev) => {
      if (prev === '0' || prev.length <= 1 || (prev.length === 2 && prev.startsWith('-'))) {
        setOverwriteOnNextDigit(true);
        return '0';
      }
      return prev.slice(0, -1);
    });
  }, [awaitingOperand, currentRaw]);

  const handleToggleSign = useCallback(() => {
    if (currentRaw === 'Error') return;
    if (currentRaw === '0' || currentRaw === '-0') return;
    setUnaryPreviewLabel(null);
    setCurrentRaw((prev) => (prev.startsWith('-') ? prev.slice(1) : `-${prev}`));
  }, [currentRaw]);

  const handlePercent = useCallback(() => {
    if (currentRaw === 'Error') return;
    const val = Number(currentRaw);
    if (!Number.isFinite(val)) return;

    let result = cleanFloat(val / 100);
    // Contextual percentage for + / - (e.g. 200 + 10% -> 200 + 20)
    if (tokens.length >= 2) {
      const lastToken = tokens[tokens.length - 1];
      const prevToken = tokens[tokens.length - 2];
      if (
        lastToken.type === 'operator' &&
        (lastToken.value === '+' || lastToken.value === '-') &&
        prevToken.type === 'number'
      ) {
        result = cleanFloat((prevToken.value * val) / 100);
      }
    }

    setUnaryPreviewLabel(null);
    setCurrentRaw(numberToRawString(result));
    setOverwriteOnNextDigit(true);
    setAwaitingOperand(false);
  }, [currentRaw, tokens]);

  const handleOperator = useCallback(
    (op: Operator) => {
      if (currentRaw === 'Error') return;

      if (justEvaluated) {
        const num = Number(currentRaw);
        const display = formatDisplayValue(numberToRawString(num));
        setTokens([
          { type: 'number', value: num, display },
          { type: 'operator', value: op },
        ]);
        setCompletedExpression('');
        setUnaryPreviewLabel(null);
        setJustEvaluated(false);
        setAwaitingOperand(true);
        setOverwriteOnNextDigit(true);
        return;
      }

      if (awaitingOperand && tokens.length > 0) {
        const last = tokens[tokens.length - 1];
        if (last.type === 'operator') {
          setTokens((prev) => [...prev.slice(0, -1), { type: 'operator', value: op }]);
          return;
        }
        if (last.type === 'rparen') {
          setTokens((prev) => [...prev, { type: 'operator', value: op }]);
          return;
        }
        if (last.type === 'lparen') {
          // Allow leading 0 <op> inside paren only if user explicitly pressed op after 0
          setTokens((prev) => [
            ...prev,
            { type: 'number', value: 0, display: '0' },
            { type: 'operator', value: op },
          ]);
          return;
        }
      }

      const num = Number(currentRaw);
      const display = unaryPreviewLabel ?? formatDisplayValue(numberToRawString(num));
      setTokens((prev) => [
        ...prev,
        { type: 'number', value: num, display },
        { type: 'operator', value: op },
      ]);
      setUnaryPreviewLabel(null);
      setAwaitingOperand(true);
      setOverwriteOnNextDigit(true);
    },
    [awaitingOperand, currentRaw, justEvaluated, tokens, unaryPreviewLabel]
  );

  const handleOpenParen = useCallback(() => {
    if (currentRaw === 'Error') {
      setTokens([{ type: 'lparen' }]);
      setCurrentRaw('0');
      setAwaitingOperand(true);
      setOverwriteOnNextDigit(true);
      setJustEvaluated(false);
      setCompletedExpression('');
      return;
    }

    if (justEvaluated) {
      setTokens([{ type: 'lparen' }]);
      setCurrentRaw('0');
      setCompletedExpression('');
      setUnaryPreviewLabel(null);
      setJustEvaluated(false);
      setAwaitingOperand(true);
      setOverwriteOnNextDigit(true);
      return;
    }

    const last = tokens[tokens.length - 1];
    if (!awaitingOperand && (!overwriteOnNextDigit || currentRaw !== '0')) {
      const num = Number(currentRaw);
      const display = unaryPreviewLabel ?? formatDisplayValue(numberToRawString(num));
      setTokens((prev) => [
        ...prev,
        { type: 'number', value: num, display },
        { type: 'operator', value: '×' },
        { type: 'lparen' },
      ]);
    } else if (last && last.type === 'rparen') {
      setTokens((prev) => [...prev, { type: 'operator', value: '×' }, { type: 'lparen' }]);
    } else {
      setTokens((prev) => [...prev, { type: 'lparen' }]);
    }

    setUnaryPreviewLabel(null);
    setCurrentRaw('0');
    setAwaitingOperand(true);
    setOverwriteOnNextDigit(true);
  }, [awaitingOperand, currentRaw, justEvaluated, overwriteOnNextDigit, tokens, unaryPreviewLabel]);

  const handleCloseParen = useCallback(() => {
    if (openParenCount <= 0 || currentRaw === 'Error') return;

    const last = tokens[tokens.length - 1];
    let nextTokens: Token[];

    if (last && last.type === 'rparen') {
      nextTokens = [...tokens, { type: 'rparen' }];
    } else if (awaitingOperand && last && last.type === 'operator') {
      // Remove trailing dangling operator or use currentRaw
      const num = Number(currentRaw);
      const display = unaryPreviewLabel ?? formatDisplayValue(numberToRawString(num));
      nextTokens = [...tokens, { type: 'number', value: num, display }, { type: 'rparen' }];
    } else {
      const num = Number(currentRaw);
      const display = unaryPreviewLabel ?? formatDisplayValue(numberToRawString(num));
      nextTokens = [...tokens, { type: 'number', value: num, display }, { type: 'rparen' }];
    }

    // Evaluate the most recent balanced parenthesized group for immediate feedback
    let depth = 0;
    let startIdx = -1;
    for (let i = nextTokens.length - 1; i >= 0; i--) {
      if (nextTokens[i].type === 'rparen') depth++;
      else if (nextTokens[i].type === 'lparen') {
        depth--;
        if (depth === 0) {
          startIdx = i;
          break;
        }
      }
    }

    if (startIdx !== -1) {
      const groupVal = evaluateTokens(nextTokens.slice(startIdx));
      if (!Number.isFinite(groupVal)) {
        setCurrentRaw('Error');
        setTokens([]);
        setAwaitingOperand(false);
        setOverwriteOnNextDigit(true);
        setJustEvaluated(true);
        return;
      }
      setCurrentRaw(numberToRawString(groupVal));
    }

    setTokens(nextTokens);
    setUnaryPreviewLabel(null);
    setAwaitingOperand(true);
    setOverwriteOnNextDigit(true);
  }, [awaitingOperand, currentRaw, openParenCount, tokens, unaryPreviewLabel]);

  const handlePi = useCallback(() => {
    if (justEvaluated) {
      setTokens([]);
      setCompletedExpression('');
      setLastBinaryOp(null);
      setJustEvaluated(false);
    }

    if (tokens.length > 0 && tokens[tokens.length - 1].type === 'rparen') {
      setTokens((prev) => [...prev, { type: 'operator', value: '×' }]);
    }

    setUnaryPreviewLabel('π');
    setCurrentRaw(numberToRawString(Math.PI));
    setOverwriteOnNextDigit(true);
    setAwaitingOperand(false);
  }, [justEvaluated, tokens]);

  const handleUnaryFn = useCallback(
    (fn: UnaryFn) => {
      if (currentRaw === 'Error') return;
      const val = Number(currentRaw);
      if (!Number.isFinite(val)) return;

      const { value, label } = applyUnaryFunction(fn, val, angleUnit);
      if (!Number.isFinite(value)) {
        setCurrentRaw('Error');
        setTokens([]);
        setCompletedExpression(label);
        setUnaryPreviewLabel(null);
        setJustEvaluated(true);
        setOverwriteOnNextDigit(true);
        setAwaitingOperand(false);
        return;
      }

      const rawRes = numberToRawString(value);

      if (justEvaluated || tokens.length === 0) {
        setTokens([]);
        setCompletedExpression(label);
        setUnaryPreviewLabel(null);
        setCurrentRaw(rawRes);
        setOverwriteOnNextDigit(true);
        setAwaitingOperand(false);
        setJustEvaluated(true);
        appendHistory(label, rawRes);
      } else {
        setUnaryPreviewLabel(label);
        setCurrentRaw(rawRes);
        setOverwriteOnNextDigit(true);
        setAwaitingOperand(false);
      }
    },
    [angleUnit, appendHistory, currentRaw, justEvaluated, tokens.length]
  );

  const handleEquals = useCallback(() => {
    if (currentRaw === 'Error') return;

    // Secret trigger: entering the configured trigger value and pressing = opens the hidden chatroom
    if (
      tokens.length === 0 &&
      !justEvaluated &&
      !awaitingOperand &&
      currentRaw === SECRET_TRIGGER_INPUT
    ) {
      setIsSecretRoomOpen(true);
      return;
    }

    // Repeated '=' on last binary operation (classic iOS behavior)
    if (justEvaluated && lastBinaryOp && tokens.length === 0) {
      const currentNum = Number(currentRaw);
      const exprTokens: Token[] = [
        { type: 'number', value: currentNum, display: formatDisplayValue(numberToRawString(currentNum)) },
        { type: 'operator', value: lastBinaryOp.op },
        { type: 'number', value: lastBinaryOp.operand, display: lastBinaryOp.operandDisplay },
      ];
      const result = evaluateTokens(exprTokens);
      const exprText = tokensToExpressionString(exprTokens);
      if (!Number.isFinite(result)) {
        setCurrentRaw('Error');
        setCompletedExpression(exprText);
        setOverwriteOnNextDigit(true);
        return;
      }
      const rawRes = numberToRawString(result);
      setCurrentRaw(rawRes);
      setCompletedExpression(exprText);
      setOverwriteOnNextDigit(true);
      appendHistory(exprText, rawRes);
      return;
    }

    if (tokens.length === 0) {
      return;
    }

    const finalTokens = [...tokens];
    const last = finalTokens[finalTokens.length - 1];

    if (last.type !== 'rparen') {
      const num = Number(currentRaw);
      const display = unaryPreviewLabel ?? formatDisplayValue(numberToRawString(num));
      finalTokens.push({ type: 'number', value: num, display });
    }

    // Balance any open parentheses
    let open = 0;
    for (const t of finalTokens) {
      if (t.type === 'lparen') open++;
      else if (t.type === 'rparen') open = Math.max(0, open - 1);
    }
    while (open > 0) {
      finalTokens.push({ type: 'rparen' });
      open--;
    }

    const exprText = tokensToExpressionString(finalTokens);
    const result = evaluateTokens(finalTokens);

    if (!Number.isFinite(result)) {
      setCurrentRaw('Error');
      setTokens([]);
      setCompletedExpression(exprText);
      setUnaryPreviewLabel(null);
      setAwaitingOperand(false);
      setOverwriteOnNextDigit(true);
      setJustEvaluated(true);
      setLastBinaryOp(null);
      return;
    }

    // Store trailing binary op for repeat '='
    if (finalTokens.length >= 2) {
      const tailNum = finalTokens[finalTokens.length - 1];
      const tailOp = finalTokens[finalTokens.length - 2];
      if (tailNum.type === 'number' && tailOp.type === 'operator') {
        setLastBinaryOp({
          op: tailOp.value,
          operand: tailNum.value,
          operandDisplay: tailNum.display,
        });
      } else {
        setLastBinaryOp(null);
      }
    }

    const rawRes = numberToRawString(result);
    setCurrentRaw(rawRes);
    setTokens([]);
    setCompletedExpression(exprText);
    setUnaryPreviewLabel(null);
    setAwaitingOperand(false);
    setOverwriteOnNextDigit(true);
    setJustEvaluated(true);
    appendHistory(exprText, rawRes);
  }, [appendHistory, awaitingOperand, currentRaw, justEvaluated, lastBinaryOp, tokens, unaryPreviewLabel]);

  const handleBackFromSecretRoom = useCallback(() => {
    setIsSecretRoomOpen(false);
    setTokens([]);
    setCurrentRaw('0');
    setOverwriteOnNextDigit(true);
    setAwaitingOperand(false);
    setJustEvaluated(false);
    setCompletedExpression('');
    setUnaryPreviewLabel(null);
    setLastBinaryOp(null);
  }, []);

  const handleSelectHistoryResult = useCallback(
    (rawResult: string) => {
      if (justEvaluated) {
        setTokens([]);
        setCompletedExpression('');
        setLastBinaryOp(null);
        setJustEvaluated(false);
      }
      setUnaryPreviewLabel(null);
      setCurrentRaw(rawResult);
      setOverwriteOnNextDigit(true);
      setAwaitingOperand(false);
      setIsHistoryOpen(false);
    },
    [justEvaluated]
  );

  // Keyboard shortcuts for desktop/iPad hardware keyboards
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isSecretRoomOpen) {
        return;
      }

      if (isHistoryOpen || isInstallGuideOpen) {
        if (e.key === 'Escape') {
          setIsHistoryOpen(false);
          setIsInstallGuideOpen(false);
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key >= '0' && e.key <= '9') {
        e.preventDefault();
        handleDigit(e.key);
      } else if (e.key === '.') {
        e.preventDefault();
        handleDecimal();
      } else if (e.key === '+') {
        e.preventDefault();
        handleOperator('+');
      } else if (e.key === '-') {
        e.preventDefault();
        handleOperator('-');
      } else if (e.key === '*') {
        e.preventDefault();
        handleOperator('×');
      } else if (e.key === '/') {
        e.preventDefault();
        handleOperator('÷');
      } else if (e.key === '^') {
        e.preventDefault();
        handleOperator('^');
      } else if (e.key === '(') {
        e.preventDefault();
        handleOpenParen();
      } else if (e.key === ')') {
        e.preventDefault();
        handleCloseParen();
      } else if (e.key === '%') {
        e.preventDefault();
        handlePercent();
      } else if (e.key === 'Enter' || e.key === '=') {
        e.preventDefault();
        handleEquals();
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackspace();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        handleClear();
      } else if (e.key.toLowerCase() === 'p') {
        e.preventDefault();
        handlePi();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleBackspace,
    handleClear,
    handleCloseParen,
    handleDecimal,
    handleDigit,
    handleEquals,
    handleOpenParen,
    handleOperator,
    handlePercent,
    handlePi,
    isHistoryOpen,
    isInstallGuideOpen,
    isSecretRoomOpen,
  ]);

  const formattedDisplay = useMemo(() => formatDisplayValue(currentRaw), [currentRaw]);

  const expressionReadout = useMemo(() => {
    if (tokens.length > 0) {
      const base = tokensToExpressionString(tokens);
      return unaryPreviewLabel ? `${base} ${unaryPreviewLabel}` : base;
    }
    return completedExpression;
  }, [completedExpression, tokens, unaryPreviewLabel]);

  // Dynamic font scaling class as numbers grow longer (scaled via clamp() in index.css)
  const displayFontSizeClass = useMemo(() => {
    const len = formattedDisplay.length;
    const sciClass = isScientific ? 'is-sci ' : '';
    if (len <= 6) return `${sciClass}`.trim();
    if (len <= 8) return `${sciClass}is-len-md`;
    if (len <= 10) return `${sciClass}is-len-lg`;
    if (len <= 12) return `${sciClass}is-len-xl`;
    if (len <= 15) return `${sciClass}is-len-xxl`;
    return `${sciClass}is-len-max`;
  }, [formattedDisplay.length, isScientific]);

  const handleInstallAction = async () => {
    if (isInstallable) {
      await install();
    } else {
      setIsInstallGuideOpen(true);
    }
  };

  if (isSecretRoomOpen) {
    return <SecretRoom room={SECRET_ROOM_ID} onBackToCalc={handleBackFromSecretRoom} />;
  }

  return (
    <div className="calc-root bg-[#0F071A] text-white">
      <main className={`ios-safe-container calc-shell ${isScientific ? 'is-scientific' : ''}`}>
        {/* Subtle Top Utility Bar */}
        <header className="calc-header flex items-center justify-between gap-2 shrink-0">
          {/* History Tape Trigger */}
          <button
            type="button"
            onClick={() => setIsHistoryOpen(true)}
            aria-label="Open calculation history"
            className="min-h-[44px] landscape:min-h-[34px] flex items-center cursor-pointer whitespace-nowrap shrink-0"
          >
            <span
              className={`h-[34px] px-3 rounded-xl flex items-center gap-1.5 text-[13px] font-medium text-white transition-colors ${
                isHistoryOpen
                  ? 'bg-[#9333EA]'
                  : 'bg-[#3F2A68] hover:bg-[#583D8C] active:bg-[#583D8C]'
              }`}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                <path d="M3 3v5h5" />
                <path d="M12 7v5l3 2" />
              </svg>
              <span>History</span>
            </span>
          </button>

          <span className="text-[13px] font-semibold tracking-tight text-[#C4B5FD] truncate">
            Virucs calc
          </span>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* In-App Install Prompt (auto-hidden when already running standalone) */}
            {!isInstalled && (isInstallable || isIOS) && (
              <button
                type="button"
                onClick={handleInstallAction}
                aria-label="Install Virucs calc"
                className="min-h-[44px] landscape:min-h-[34px] flex items-center cursor-pointer whitespace-nowrap shrink-0"
              >
                <span className="h-[34px] px-2.5 rounded-xl bg-[#251742] hover:bg-[#3F2A68] text-[#EDE9FE] hover:text-white flex items-center gap-1 text-[12px] font-medium transition-colors">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 3v12" />
                    <path d="M8 11l4 4 4-4" />
                    <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
                  </svg>
                  <span>Install</span>
                </span>
              </button>
            )}

            {/* Scientific Mode Toggle (Portrait only; automatically shown in Landscape) */}
            <button
              type="button"
              onClick={() => setIsScientific((prev) => !prev)}
              aria-label={isScientific ? 'Switch to standard calculator' : 'Switch to scientific calculator'}
              aria-pressed={isScientific}
              className="calc-sci-toggle min-h-[44px] flex items-center cursor-pointer whitespace-nowrap shrink-0"
            >
              <span
                className={`h-[34px] px-3 rounded-xl flex items-center gap-1.5 text-[13px] font-medium text-white transition-colors ${
                  isScientific
                    ? 'bg-[#9333EA] active:bg-[#7E22CE]'
                    : 'bg-[#3F2A68] hover:bg-[#583D8C] active:bg-[#583D8C]'
                }`}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="4" y="2" width="16" height="20" rx="3" />
                  <path d="M8 6h8" />
                  <path d="M8 11h2M14 11h2M8 15h2M14 15h2M8 19h2M14 19h2" />
                </svg>
                <span>Sci</span>
              </span>
            </button>
          </div>
        </header>

        {/* Display Area (swipe left/right to delete last digit) */}
        <section
          aria-label="Calculator display"
          onTouchStart={(e) => {
            touchStartX.current = e.touches[0].clientX;
          }}
          onTouchEnd={(e) => {
            if (touchStartX.current === null) return;
            const deltaX = e.changedTouches[0].clientX - touchStartX.current;
            touchStartX.current = null;
            if (Math.abs(deltaX) > 36) {
              handleBackspace();
            }
          }}
          className="calc-display-section flex flex-col justify-end items-end px-1 overflow-hidden"
        >
          {/* Subtle Expression / Operation Line */}
          <div
            className="calc-expression-line w-full text-right text-[#C4B5FD] font-normal tabular-nums truncate"
            aria-live="off"
          >
            {expressionReadout}
          </div>

          {/* Primary Numeric Readout */}
          <div
            role="status"
            aria-live="polite"
            className={`calc-primary-readout w-full text-right font-light tracking-[-0.02em] leading-[1.05] text-white tabular-nums whitespace-nowrap overflow-hidden transition-[font-size] duration-100 ${displayFontSizeClass}`}
          >
            {formattedDisplay}
          </div>
        </section>

        {/* Keypad Container: Vertical stack in Portrait, Unified 2-zone Horizontal Grid in Landscape */}
        <section aria-label="Calculator keypad" className="calc-keypad-layout">
          {/* Scientific Keypad (Toggleable in Portrait, Automatic Left Grid in Landscape) */}
          <div className={`calc-sci-grid ${isScientific ? '' : 'is-hidden-portrait'}`}>
              <CalcButton
                label="sin"
                ariaLabel="Sine"
                variant="scientific"
                onPress={() => handleUnaryFn('sin')}
              />
              <CalcButton
                label="cos"
                ariaLabel="Cosine"
                variant="scientific"
                onPress={() => handleUnaryFn('cos')}
              />
              <CalcButton
                label="tan"
                ariaLabel="Tangent"
                variant="scientific"
                onPress={() => handleUnaryFn('tan')}
              />
              <CalcButton
                label={angleUnit}
                ariaLabel={`Toggle angle unit, currently ${angleUnit}`}
                variant="scientific"
                onPress={() => setAngleUnit((u) => (u === 'DEG' ? 'RAD' : 'DEG'))}
              />

              <CalcButton
                label="ln"
                ariaLabel="Natural logarithm"
                variant="scientific"
                onPress={() => handleUnaryFn('ln')}
              />
              <CalcButton
                label="log"
                ariaLabel="Base-10 logarithm"
                variant="scientific"
                onPress={() => handleUnaryFn('log')}
              />
              <CalcButton
                label="√"
                ariaLabel="Square root"
                variant="scientific"
                onPress={() => handleUnaryFn('sqrt')}
              />
              <CalcButton
                label={
                  <span>
                    x<sup className="text-[0.58em] ml-[1px]">2</sup>
                  </span>
                }
                ariaLabel="Square"
                variant="scientific"
                onPress={() => handleUnaryFn('sq')}
              />

              <CalcButton
                label={
                  <span>
                    x<sup className="text-[0.58em] ml-[1px]">y</sup>
                  </span>
                }
                ariaLabel="Power x to the y"
                variant="scientific"
                isActiveOperator={activeOperator === '^'}
                onPress={() => handleOperator('^')}
              />
              <CalcButton
                label="π"
                ariaLabel="Pi"
                variant="scientific"
                onPress={handlePi}
              />
              <CalcButton
                label="("
                ariaLabel="Open parenthesis"
                variant="scientific"
                onPress={handleOpenParen}
              />
              <CalcButton
                label={
                  <span className="flex items-baseline">
                    )
                    {openParenCount > 0 && (
                      <span className="ml-0.5 text-[0.58em] text-[#C084FC]">{openParenCount}</span>
                    )}
                  </span>
                }
                ariaLabel="Close parenthesis"
                variant="scientific"
                onPress={handleCloseParen}
              />
            </div>

          {/* Standard 4x5 Calculator Keypad */}
          <div className="calc-std-grid">
            {/* Row 1 */}
            <CalcButton
              label={isClearEntry ? 'C' : 'AC'}
              ariaLabel={isClearEntry ? 'Clear entry' : 'All clear'}
              variant="function"
              isCompact={isScientific}
              onPress={handleClear}
            />
            <CalcButton
              label={
                <svg className="w-[1em] h-[1em]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round">
                  <path d="M7 5v6M4 8h6" />
                  <path d="M18 5L6 19" />
                  <path d="M14 17h6" />
                </svg>
              }
              ariaLabel="Plus or minus"
              variant="function"
              isCompact={isScientific}
              onPress={handleToggleSign}
            />
            <CalcButton
              label="%"
              ariaLabel="Percent"
              variant="function"
              isCompact={isScientific}
              onPress={handlePercent}
            />
            <CalcButton
              label="÷"
              ariaLabel="Divide"
              variant="operator"
              isCompact={isScientific}
              isActiveOperator={activeOperator === '÷'}
              onPress={() => handleOperator('÷')}
            />

            {/* Row 2 */}
            <CalcButton label="7" ariaLabel="7" variant="number" isCompact={isScientific} onPress={() => handleDigit('7')} />
            <CalcButton label="8" ariaLabel="8" variant="number" isCompact={isScientific} onPress={() => handleDigit('8')} />
            <CalcButton label="9" ariaLabel="9" variant="number" isCompact={isScientific} onPress={() => handleDigit('9')} />
            <CalcButton
              label="×"
              ariaLabel="Multiply"
              variant="operator"
              isCompact={isScientific}
              isActiveOperator={activeOperator === '×'}
              onPress={() => handleOperator('×')}
            />

            {/* Row 3 */}
            <CalcButton label="4" ariaLabel="4" variant="number" isCompact={isScientific} onPress={() => handleDigit('4')} />
            <CalcButton label="5" ariaLabel="5" variant="number" isCompact={isScientific} onPress={() => handleDigit('5')} />
            <CalcButton label="6" ariaLabel="6" variant="number" isCompact={isScientific} onPress={() => handleDigit('6')} />
            <CalcButton
              label="−"
              ariaLabel="Subtract"
              variant="operator"
              isCompact={isScientific}
              isActiveOperator={activeOperator === '-'}
              onPress={() => handleOperator('-')}
            />

            {/* Row 4 */}
            <CalcButton label="1" ariaLabel="1" variant="number" isCompact={isScientific} onPress={() => handleDigit('1')} />
            <CalcButton label="2" ariaLabel="2" variant="number" isCompact={isScientific} onPress={() => handleDigit('2')} />
            <CalcButton label="3" ariaLabel="3" variant="number" isCompact={isScientific} onPress={() => handleDigit('3')} />
            <CalcButton
              label="+"
              ariaLabel="Add"
              variant="operator"
              isCompact={isScientific}
              isActiveOperator={activeOperator === '+'}
              onPress={() => handleOperator('+')}
            />

            {/* Row 5 */}
            <CalcButton
              label="0"
              ariaLabel="0"
              variant="number"
              isCompact={isScientific}
              onPress={() => handleDigit('0')}
            />
            <CalcButton
              label="."
              ariaLabel="Decimal point"
              variant="number"
              isCompact={isScientific}
              onPress={handleDecimal}
            />
            <CalcButton
              label="⌫"
              ariaLabel="Backspace"
              variant="function"
              isCompact={isScientific}
              onPress={handleBackspace}
            />
            <CalcButton
              label="="
              ariaLabel="Equals"
              variant="operator"
              isCompact={isScientific}
              onPress={handleEquals}
            />
          </div>
        </section>
      </main>

      {/* Slide-Down History Tape */}
      <HistoryTape
        isOpen={isHistoryOpen}
        entries={history}
        onClose={() => setIsHistoryOpen(false)}
        onSelectResult={handleSelectHistoryResult}
        onClearHistory={() => setHistory([])}
      />

      {/* iOS Add to Home Screen Modal */}
      <InstallGuideModal
        isOpen={isInstallGuideOpen}
        onClose={() => setIsInstallGuideOpen(false)}
      />
    </div>
  );
}
