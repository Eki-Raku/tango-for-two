import { errorUserMessage } from "~/lib/api-error";

// 任务已结束，旧的通用服务提示需要按画像业务解释；不从错误正文猜原因。
const AVATAR_ERROR_MESSAGES: Record<string, string> = {
  "LLM-2001": "生图服务尚未配置，请在设置中检查模型与网关",
  "LLM-2002": "尚未分配生图模型，请在设置中选择图像生成模型",
  "LLM-2003": "生图网关连接配置有误，请在设置中检查地址和密钥",
  "LLM-2004": "所选模型无法处理此次图像请求，请检查模型配置",
  "LLM-2006": "本次生图所需预算不足，请先查看用量与预算",
  "LLM-2007": "当前套餐尚未配置可用周期额度，请联系管理员",
  "LLM-2008": "当前计费周期已结束，请稍后重试或检查套餐状态",
  "LLM-2009": "模型价格目录未就绪或与当前连接不一致，请先同步模型与价格",
  "LLM-2010": "当前生图模型暂无有效价格配置，请核对模型名称或同步价格",
  "LLM-3001": "生图请求等待超时，请先查看任务状态，避免连续重新生成",
  "LLM-3002": "生图服务请求过多，请稍后再试",
  "LLM-3003": "生图服务认证或访问被拒绝，请检查网关密钥、模型权限和额度",
  "LLM-3004": "生图请求未被模型服务接受，请检查所选模型和参考图",
  "LLM-3005": "模型服务处理出错，本次任务未完成；请稍后再试，持续失败时检查模型与网关",
  "LLM-3006": "生图服务返回的结果无法解析，请检查模型与网关后再试",
  "LLM-3009": "连接生图服务时网络异常，请检查网关连接后再试",
  "LLM-3010": "参考图暂时无法读取，请检查参考图后再试",
  "LLM-3011": "生图服务免费额度已用尽，请检查提供方额度与付费设置",
  "LLM-3012": "生图模型访问被拒绝，请检查模型权限与服务设置",
  "LLM-3013": "本次图像请求未通过提供方内容审核，请调整描述或参考图",
  "LLM-3014": "生图请求已中断，结果尚未确认；提供方可能仍在处理或计费，请勿连续重新生成",
  "LLM-3015": "生图服务正在失败冷却期，本次未发送新请求，请稍后再试",
  "LLM-3999": "本次生图遇到未识别的模型服务错误，请在任务页查看记录",
  AVATAR_CONFIG_MODEL_MISSING: "尚未配置可用的图片模型，请检查模型设置",
  AVATAR_GENERATION_FAILED: "本次图片生成未完成，请检查图片模型或参考图",
  AVATAR_STALE_ROLE_MEDIA: "角色资料已变更，本次图片未应用",
  AVATAR_UPSTREAM_UNKNOWN: "图片请求结果未确认，请先检查服务用量再决定是否重新生成",
};

type AvatarFailure = {
  error_code?: string | null;
  error_message?: string | null;
};

export function avatarTaskErrorMessage(task: AvatarFailure): string {
  const fallback = "本次画像任务未完成，请在任务页查看记录";
  return AVATAR_ERROR_MESSAGES[task.error_code || ""]
    || errorUserMessage(new Error(task.error_message || fallback), fallback);
}

export function avatarTaskFailureNotice(task: AvatarFailure, roleName?: string | null): string {
  const outcome = task.error_code === "AVATAR_STALE_ROLE_MEDIA" ? "画像未应用"
    : "画像生成失败";
  return `${roleName ? `${roleName}的` : "角色"}${outcome}：${avatarTaskErrorMessage(task)}`;
}
