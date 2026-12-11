import { centerCrop, makeAspectCrop, type PercentCrop } from "react-image-crop";

/** 角色从左上角取最大区域；个人头像保留居中选区。 */
export function initialAvatarCrop(width: number, height: number, aspect: number, placement: "center" | "top-left" = "center"): PercentCrop {
  if (placement === "center") return centerCrop(makeAspectCrop({ unit: "%", width: 90 }, aspect, width, height), width, height);
  const sourceAspect = width / height;
  return { unit: "%", x: 0, y: 0, width: Math.min(1, aspect / sourceAspect) * 100, height: Math.min(1, sourceAspect / aspect) * 100 };
}
