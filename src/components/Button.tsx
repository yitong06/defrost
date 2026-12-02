import type { ButtonHTMLAttributes } from 'react';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

export function Button({ className = '', children, ...rest }: ButtonProps) {
  return (
    <button
      className={`inline-flex min-h-[48px] items-center justify-center rounded-xl px-6 text-lg font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 focus-visible:ring-offset-2 ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}
