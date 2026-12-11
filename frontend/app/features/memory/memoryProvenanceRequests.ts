/** 所有权、修订与请求轮次共同约束迟到响应，关闭面板也使当前轮次失效。 */
export function createProvenanceRequestGuard() {
  let generation = 0;
  return {
    invalidate: () => { generation++; },
    begin: (key: string, currentKey: () => string) => {
      const request = ++generation;
      return () => request === generation && key === currentKey();
    },
  };
}
