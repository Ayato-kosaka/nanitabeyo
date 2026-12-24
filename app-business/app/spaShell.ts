import { createContext } from "react";

/** ビルドのときに «殻だけの HTML»（__spa-fallback.html）を描いている間だけ true */
export const SpaShellContext = createContext(false);
