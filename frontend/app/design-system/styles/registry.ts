// 纹理与卡座部件由 CSS 变量载入。这里保留绘制前所需的纸色和 React 读取的空状态插画。
export const redSealStyle = {
  id: "red-seal",
  paper: {
    light: "#f5f3f5",
    dark: "#171418",
  },
  illustrations: {
    emptyChat: {
      light: "/skins/red-seal/illustrations/empty-chat-light.webp",
      dark: "/skins/red-seal/illustrations/empty-chat-dark.webp",
    },
    emptyDiary: {
      light: "/skins/red-seal/illustrations/empty-diary-light.webp",
      dark: "/skins/red-seal/illustrations/empty-diary-dark.webp",
    },
    emptyMemory: {
      light: "/skins/red-seal/illustrations/empty-memory-light.webp",
      dark: "/skins/red-seal/illustrations/empty-memory-dark.webp",
    },
  },
} as const;
