import React, { useState } from 'react';

export type CalcButtonVariant = 'number' | 'function' | 'operator' | 'scientific';

interface CalcButtonProps {
  label: React.ReactNode;
  ariaLabel: string;
  variant: CalcButtonVariant;
  isActiveOperator?: boolean;
  isCompact?: boolean;
  onPress: () => void;
}

export const CalcButton: React.FC<CalcButtonProps> = ({
  label,
  ariaLabel,
  variant,
  isActiveOperator = false,
  isCompact = false,
  onPress,
}) => {
  const [isPressed, setIsPressed] = useState(false);

  const getBackgroundColor = () => {
    if (variant === 'operator') {
      if (isActiveOperator) {
        return isPressed ? '#F3E8FF' : '#FFFFFF';
      }
      return isPressed ? '#7E22CE' : '#9333EA';
    }
    if (variant === 'scientific' && isActiveOperator) {
      return isPressed ? '#7E22CE' : '#9333EA';
    }
    if (variant === 'function' || variant === 'scientific') {
      return isPressed ? '#583D8C' : '#3F2A68';
    }
    // number
    return isPressed ? '#3F2A68' : '#251742';
  };

  const getTextColor = () => {
    if (variant === 'operator' && isActiveOperator) {
      return '#7E22CE';
    }
    return '#FFFFFF';
  };

  const variantClass =
    variant === 'operator'
      ? 'calc-btn--operator'
      : variant === 'scientific'
        ? 'calc-btn--scientific'
        : variant === 'function'
          ? 'calc-btn--function'
          : 'calc-btn--number';
  const compactClass = isCompact && variant !== 'scientific' ? 'calc-btn--compact' : '';

  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onPointerDown={() => setIsPressed(true)}
      onPointerUp={() => setIsPressed(false)}
      onPointerCancel={() => setIsPressed(false)}
      onPointerLeave={() => setIsPressed(false)}
      onClick={onPress}
      style={{
        backgroundColor: getBackgroundColor(),
        color: getTextColor(),
        transition: isPressed ? 'none' : 'background-color 140ms ease-out, color 140ms ease-out, transform 120ms ease-out',
        transform: isPressed ? 'scale(0.96)' : 'scale(1)',
      }}
      className={`calc-btn ${variantClass} ${compactClass} flex items-center justify-center select-none cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60 whitespace-nowrap`}
    >
      {label}
    </button>
  );
};
