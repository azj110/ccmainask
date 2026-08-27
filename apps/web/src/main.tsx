import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import "./styles/tokens.css";
import "./styles/dashboard.css";
import "./styles/v20-features.css";
import "./styles/v20-help.css";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<App />);
}
