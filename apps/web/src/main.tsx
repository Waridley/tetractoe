import ReactDOM from "react-dom/client";
import App from "./App";
import { migrateLegacyLocalStorage } from "./legacy";
import "./styles.css";

migrateLegacyLocalStorage();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<App />);
