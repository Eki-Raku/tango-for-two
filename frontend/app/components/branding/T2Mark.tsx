import type { ComponentProps } from "react";
import { publicBrand } from "~/branding/publicBrand";

/**
 * T² 品牌标识：已验收的圆角 T 与上标 2。
 * primary 为珊瑚底应用标；mono / white 分别用于浅色 / 深色背景。
 * 运行资产由 app/brand/t2-mark.json 和 npm --prefix app run icons 统一生成。
 */
export type T2MarkVariant = "primary" | "mono" | "white";

const SRC: Record<T2MarkVariant, string> = {
  primary: "/logo.svg",
  mono: "/logo-mono.svg",
  white: "/logo-white.svg",
};

export default function T2Mark(
  props: ComponentProps<"img"> & { variant?: T2MarkVariant }
) {
  const { variant = "primary", ...rest } = props;
  return <img src={SRC[variant]} alt={publicBrand.public_name} {...rest} />;
}
