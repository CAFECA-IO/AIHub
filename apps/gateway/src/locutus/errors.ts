/** Info: (20270102 - Luphia) 分詞與派單的錯誤分類 */
export class HubError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Info: (20270102 - Luphia) no_node：沒有節點供應這個模型；busy：都滿了；node：節點回報失敗；unlinked：節點斷線；aborted：呼叫端取消 */
    readonly reason: "no_node" | "busy" | "node" | "unlinked" | "aborted" | "queue_timeout" | "tokenizer" | "invalid_input",
  ) {
    super(message);
    this.name = "HubError";
  }
}
