import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { installMaterialMotion } from "./material-motion";
import "./styles.css";
import "./theme.css";
import "./material.css";

const root = document.getElementById("root");
if (!root) throw new Error("缺少应用根节点");
installMaterialMotion();
createRoot(root).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
