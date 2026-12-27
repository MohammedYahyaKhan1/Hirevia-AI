import React from "react";
import CodeMirror from "@uiw/react-codemirror";
import { oneDark } from "@codemirror/theme-one-dark";

function mode(load) {
  return React.lazy(async () => {
    const extensions = [(await load())()];
    return { default: props => <CodeMirror {...props} extensions={extensions} /> };
  });
}
const editors = {
  javascript: mode(async () => (await import("@codemirror/lang-javascript")).javascript),
  python: mode(async () => (await import("@codemirror/lang-python")).python),
  cpp: mode(async () => (await import("@codemirror/lang-cpp")).cpp),
  java: mode(async () => (await import("@codemirror/lang-java")).java),
};

export default function CodeEditor({language,theme,...props}) {
  const Editor = editors[language];
  return <Editor {...props} theme={theme === "dark" ? oneDark : "light"} />;
}
