import type { AuthUserProfile } from "~/lib/api";


export type ProfileGender = AuthUserProfile["gender"];

export function profileDisplayTimezone(user: Pick<AuthUserProfile, "display_timezone" | "user_timezone"> | null | undefined): string {
  return user?.display_timezone || user?.user_timezone || "Asia/Shanghai";
}

export type ProfileDraft = {
  user_name: string;
  gender: ProfileGender;
  timezone: string;
};

export function validateProfileDraft(draft: ProfileDraft): Partial<Record<keyof ProfileDraft, string>> {
  const errors: Partial<Record<keyof ProfileDraft, string>> = {};
  const name = draft.user_name.trim();
  if (!name) {
    errors.user_name = "请输入你的称呼";
  } else if (name.length > 64) {
    errors.user_name = "称呼不能超过 64 个字符";
  }
  return errors;
}

/** 性别下拉选项；空字符串表示未填写，提交前转回 null。 */
export const GENDER_OPTIONS = [
  { value: "", label: "未填写" },
  { value: "female", label: "女性" },
  { value: "male", label: "男性" },
  { value: "non_binary", label: "非二元" },
  { value: "undisclosed", label: "不公开" },
] as const;

export function genderLabel(gender: ProfileGender): string {
  if (!gender) return "未填写";
  return ({
    female: "女性",
    male: "男性",
    non_binary: "非二元",
    undisclosed: "不公开",
  } satisfies Record<Exclude<ProfileGender, null>, string>)[gender];
}

/** 仅遮罩主页展示；编辑与验证仍使用完整联系方式。 */
export function maskContact(value: string | null | undefined, channel: "email" | "sms"): string {
  if (!value) return "未绑定";
  if (channel === "email") {
    const at = value.lastIndexOf("@");
    return at > 0 ? `${value.slice(0, Math.min(2, at))}•••${value.slice(at)}` : "••••";
  }
  return value.length > 7 ? `${value.slice(0, 3)} •••• ${value.slice(-4)}` : "••••";
}
