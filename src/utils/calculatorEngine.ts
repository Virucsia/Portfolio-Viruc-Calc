export type Operator = '+' | '-' | '×' | '÷' | '^';
export type AngleUnit = 'DEG' | 'RAD';
export type UnaryFn = 'sin' | 'cos' | 'tan' | 'ln' | 'log' | 'sqrt' | 'sq';

export interface HistoryEntry {
  id: string;
  expression: string;
  result: string;
  rawResult: string;
  timestamp: number;
}

export type Token =
  | { type: 'number'; value: number; display: string }
  | { type: 'operator'; value: Operator }
  | { type: 'lparen' }
  | { type: 'rparen' };

const MAX_DIGITS = 15;

/**
 * Eliminates classic IEEE-754 floating-point noise such as
 * 0.1 + 0.2 = 0.30000000000000004 or sin(pi) = 1.2246e-16.
 */
export function cleanFloat(num: number): number {
  if (!Number.isFinite(num)) return num;
  if (Math.abs(num) < 1e-12) return 0;

  // Round to 12 significant digits to strip binary representation drift
  const rounded = Number(num.toPrecision(12));
  if (Math.abs(rounded) < 1e-12) return 0;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function numberToRawString(num: number): string {
  if (!Number.isFinite(num)) return 'Error';
  const cleaned = cleanFloat(num);
  if (cleaned === 0) return '0';

  const abs = Math.abs(cleaned);
  if (abs >= 1e12 || (abs > 0 && abs < 1e-9)) {
    return cleaned.toExponential(6).replace(/\.?0+e/, 'e');
  }

  return String(cleaned);
}

/**
 * Formats a raw numeric string (possibly mid-typing like "1234." or "-0.00")
 * with thousands separators for clean iOS readout.
 */
export function formatDisplayValue(raw: string): string {
  if (raw === 'Error' || raw === 'NaN' || raw === 'Infinity' || raw === '-Infinity') {
    return 'Error';
  }
  if (raw.includes('e') || raw.includes('E')) {
    return raw;
  }

  const isNegative = raw.startsWith('-');
  const unsigned = isNegative ? raw.slice(1) : raw;
  const parts = unsigned.split('.');
  const intPart = parts[0] || '0';
  const decPart = parts.length > 1 ? parts[1] : null;

  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const prefix = isNegative ? '-' : '';

  if (decPart !== null) {
    return `${prefix}${formattedInt}.${decPart}`;
  }
  return `${prefix}${formattedInt}`;
}

export function tokensToExpressionString(tokens: Token[]): string {
  return tokens
    .map((t) => {
      if (t.type === 'number') return t.display;
      if (t.type === 'operator') return t.value === '^' ? '^' : ` ${t.value} `;
      if (t.type === 'lparen') return '(';
      return ')';
    })
    .join('')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim();
}

function precedence(op: Operator): number {
  if (op === '+' || op === '-') return 1;
  if (op === '×' || op === '÷') return 2;
  return 3; // '^'
}

function isRightAssociative(op: Operator): boolean {
  return op === '^';
}

function applyBinaryOp(left: number, right: number, op: Operator): number {
  switch (op) {
    case '+':
      return cleanFloat(left + right);
    case '-':
      return cleanFloat(left - right);
    case '×':
      return cleanFloat(left * right);
    case '÷':
      if (right === 0) return NaN;
      return cleanFloat(left / right);
    case '^':
      return cleanFloat(Math.pow(left, right));
  }
}

/**
 * Evaluates a balanced token sequence respecting standard operator precedence
 * and parentheses using Shunting-Yard + RPN evaluation.
 */
export function evaluateTokens(rawTokens: Token[]): number {
  if (rawTokens.length === 0) return 0;

  // Clone and auto-balance any unclosed '(' at the end
  const tokens = [...rawTokens];
  let openParens = 0;
  for (const t of tokens) {
    if (t.type === 'lparen') openParens++;
    else if (t.type === 'rparen') openParens = Math.max(0, openParens - 1);
  }
  while (openParens > 0) {
    tokens.push({ type: 'rparen' });
    openParens--;
  }

  const output: Array<{ type: 'number'; value: number } | { type: 'operator'; value: Operator }> = [];
  const opStack: Array<{ type: 'operator'; value: Operator } | { type: 'lparen' }> = [];

  for (const token of tokens) {
    if (token.type === 'number') {
      output.push({ type: 'number', value: token.value });
    } else if (token.type === 'operator') {
      while (opStack.length > 0) {
        const top = opStack[opStack.length - 1];
        if (
          top.type === 'operator' &&
          (precedence(top.value) > precedence(token.value) ||
            (precedence(top.value) === precedence(token.value) && !isRightAssociative(token.value)))
        ) {
          output.push(opStack.pop() as { type: 'operator'; value: Operator });
        } else {
          break;
        }
      }
      opStack.push({ type: 'operator', value: token.value });
    } else if (token.type === 'lparen') {
      opStack.push({ type: 'lparen' });
    } else if (token.type === 'rparen') {
      while (opStack.length > 0 && opStack[opStack.length - 1].type !== 'lparen') {
        output.push(opStack.pop() as { type: 'operator'; value: Operator });
      }
      if (opStack.length > 0 && opStack[opStack.length - 1].type === 'lparen') {
        opStack.pop();
      }
    }
  }

  while (opStack.length > 0) {
    const top = opStack.pop()!;
    if (top.type === 'operator') {
      output.push(top);
    }
  }

  const evalStack: number[] = [];
  for (const item of output) {
    if (item.type === 'number') {
      evalStack.push(item.value);
    } else {
      const right = evalStack.pop();
      const left = evalStack.pop();
      if (left === undefined || right === undefined) return NaN;
      const res = applyBinaryOp(left, right, item.value);
      if (!Number.isFinite(res)) return NaN;
      evalStack.push(res);
    }
  }

  if (evalStack.length !== 1) return NaN;
  return cleanFloat(evalStack[0]);
}

export function applyUnaryFunction(
  fn: UnaryFn,
  value: number,
  angleUnit: AngleUnit
): { value: number; label: string } {
  const formattedArg = numberToRawString(value);
  const toRad = (v: number) => (angleUnit === 'DEG' ? (v * Math.PI) / 180 : v);

  switch (fn) {
    case 'sin': {
      const rad = toRad(value);
      return {
        value: cleanFloat(Math.sin(rad)),
        label: `sin(${formattedArg}${angleUnit === 'DEG' ? '°' : ''})`,
      };
    }
    case 'cos': {
      const rad = toRad(value);
      return {
        value: cleanFloat(Math.cos(rad)),
        label: `cos(${formattedArg}${angleUnit === 'DEG' ? '°' : ''})`,
      };
    }
    case 'tan': {
      if (angleUnit === 'DEG') {
        const mod = ((value % 180) + 180) % 180;
        if (Math.abs(mod - 90) < 1e-10) {
          return { value: NaN, label: `tan(${formattedArg}°)` };
        }
      } else {
        const cosVal = Math.cos(value);
        if (Math.abs(cosVal) < 1e-12) {
          return { value: NaN, label: `tan(${formattedArg})` };
        }
      }
      const rad = toRad(value);
      return {
        value: cleanFloat(Math.tan(rad)),
        label: `tan(${formattedArg}${angleUnit === 'DEG' ? '°' : ''})`,
      };
    }
    case 'ln': {
      if (value <= 0) return { value: NaN, label: `ln(${formattedArg})` };
      return { value: cleanFloat(Math.log(value)), label: `ln(${formattedArg})` };
    }
    case 'log': {
      if (value <= 0) return { value: NaN, label: `log(${formattedArg})` };
      return { value: cleanFloat(Math.log10(value)), label: `log(${formattedArg})` };
    }
    case 'sqrt': {
      if (value < 0) return { value: NaN, label: `√(${formattedArg})` };
      return { value: cleanFloat(Math.sqrt(value)), label: `√(${formattedArg})` };
    }
    case 'sq': {
      return { value: cleanFloat(value * value), label: `(${formattedArg})²` };
    }
  }
}

export function appendDigitToRaw(currentRaw: string, digit: string, overwrite: boolean): string {
  if (currentRaw === 'Error' || overwrite) {
    return digit;
  }
  const digitCount = currentRaw.replace(/[^0-9]/g, '').length;
  if (digitCount >= MAX_DIGITS) {
    return currentRaw;
  }
  if (currentRaw === '0') {
    return digit;
  }
  if (currentRaw === '-0') {
    return `-${digit}`;
  }
  return currentRaw + digit;
}

export function appendDecimalToRaw(currentRaw: string, overwrite: boolean): string {
  if (currentRaw === 'Error' || overwrite) {
    return '0.';
  }
  if (currentRaw.includes('.')) {
    return currentRaw;
  }
  return `${currentRaw}.`;
}
