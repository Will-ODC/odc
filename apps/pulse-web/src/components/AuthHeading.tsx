import { useEffect, useRef } from "react";
import "./SignIn.css";

export function AuthHeading({ children }: { children: string }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), [children]);
  return (
    <h1 ref={heading} className="signin__title" tabIndex={-1}>
      {children}
    </h1>
  );
}
