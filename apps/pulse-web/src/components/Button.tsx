import { forwardRef } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import "./Button.css";

export type ButtonVariant = "primary" | "secondary" | "quiet";

/**
 * Boxed buttons also come in a small size for inline actions and retries.
 */
type Size =
  | { variant: ButtonVariant; size?: never }
  | { variant: "primary" | "secondary"; size: "small" };

export function buttonClasses(variant: ButtonVariant, size?: "small"): string {
  return `btn btn--${variant}${size ? ` btn--${size}` : ""}`;
}

export const Button = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> &
    Size & {
      children: ReactNode;
      href?: string;
    }
>(function Button({ variant, size, className, children, href, ...props }, ref) {
  const classes = buttonClasses(variant, size);
  const classNames = className ? `${classes} ${className}` : classes;
  if (href !== undefined) {
    return (
      <a className={classNames} href={href}>
        {children}
      </a>
    );
  }
  return (
    <button ref={ref} className={classNames} {...props}>
      {children}
    </button>
  );
});
