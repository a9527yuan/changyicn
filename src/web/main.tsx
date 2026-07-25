import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

const root = ReactDOM.createRoot(document.getElementById("root")!);
const isLiveWorkbench =
  window.location.pathname === "/live" ||
  window.location.pathname.startsWith("/live/");

if (isLiveWorkbench) {
  void Promise.all([
    import("./LiveWorkbench"),
    import("./live-workbench.css"),
  ]).then(([{ LiveWorkbench }]) => {
    root.render(
      <React.StrictMode>
        <LiveWorkbench />
      </React.StrictMode>,
    );
  });
} else {
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
