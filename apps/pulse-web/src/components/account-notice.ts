import { createContext } from "react";

export const AccountNoticeContext = createContext<{
  message: string;
  dismiss: () => void;
} | null>(null);
