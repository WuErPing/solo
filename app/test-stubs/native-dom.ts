// React Native combines nested style arrays from left to right. The DOM
// components used by our unit tests expect one CSS object instead.
export function nativeDomProps(props: Record<string, unknown>) {
  const { style, ...rest } = props;
  if (!Array.isArray(style)) return props;
  return { ...rest, style: Object.assign({}, ...style.flat(Infinity).filter(Boolean)) };
}
