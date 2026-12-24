const supported =
  /^(ts|tsx|typescript|js|jsx|javascript|json|python|py|bash|sh|shell|html|css|markdown|md|sql|diff|patch|yaml|yml)$/i;
const tokens =
  /^[-+@].*$|\/\/[^\n]*|#[^\n]*|"[^"\n]*"|'[^'\n]*'|<\/?[\w-]+|\b(?:const|let|var|if|else|function|return|async|await|import|from|export|class|interface|type|def|in|for|while|echo|true|false|null|select|insert|where|update|join|as|and|or|\d+)\b|\b[\w-]{1,64}(?=:)|\*\*[^*\n]+\*\*/gim;
export function highlight(language: string, code: string) {
  if (!supported.test(language) || code.length > 32000) return [code];
  return code.split(new RegExp("(" + tokens.source + ")", tokens.flags));
}
export function quote(text: string) {
  return (
    text
      .split("\n")
      .map((line) => "> " + line)
      .join("\n") + "\n\n"
  );
}
export interface ChatBlock {
  usage?: import("./contextMeter.js").Usage;
  artifactId?: string;
  role: string;
  content: string;
  timestamp?: string;
  runId?: string;
  routine?: boolean;
  cancelled?: boolean;
  trace?: string[];
}
