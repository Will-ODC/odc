import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import "./path-cards.css";
import "./results.css";
import { App } from "./App.js";

const root = document.getElementById("root");
if (!root) {
  throw new Error("index.html is missing #root");
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
