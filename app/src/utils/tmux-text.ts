// Match the language used by the terminal width selector on web and native.
const chinese = Intl.DateTimeFormat().resolvedOptions().locale.startsWith("zh");

export function tmuxText(zh: string, en: string) {
  return chinese ? zh : en;
}
