/** The UI primitives the shell actually uses: a button, an icon button, a switch. */
import type { ReactNode } from 'react';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

interface IconButtonProps {
  title: string;
  active?: boolean;
  onClick: () => void;
  children: ReactNode;
}
export function IconButton({ title, active, onClick, children }: IconButtonProps) {
  return (
    <button
      type="button"
      className={cx('icon-btn', active && 'is-active')}
      title={title}
      aria-label={title}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

interface ButtonProps {
  onClick: () => void;
  children: ReactNode;
  variant?: 'default' | 'primary' | 'ghost';
  icon?: ReactNode;
  disabled?: boolean;
  title?: string;
}
export function Button({ onClick, children, variant = 'default', icon, disabled, title }: ButtonProps) {
  return (
    <button
      type="button"
      className={cx('btn', `btn-${variant}`)}
      onClick={onClick}
      disabled={disabled}
      title={title}
    >
      {icon}
      {children}
    </button>
  );
}

interface ToggleProps {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  title?: string;
}
export function Toggle({ label, checked, onChange, title }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={title}
      className={cx('toggle', checked && 'is-on')}
      onClick={() => onChange(!checked)}
    >
      <span className="toggle-track">
        <span className="toggle-thumb" />
      </span>
      <span className="toggle-label">{label}</span>
    </button>
  );
}
