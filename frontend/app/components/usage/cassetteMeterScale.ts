export const CASSETTE_TICK_COUNT = 20;

/**
 * 将已用比例向上取整到磁带标尺的 20 格刻度（每格 5%，对齐 cassette-ruler.svg）：
 * 只要实际用量大于 0（哪怕 0.01 credit），至少点亮 1 格，避免新用户误以为刻度无作用。
 */
export function computeCassetteTickPercent(ratioValue: number): number {
  if (!Number.isFinite(ratioValue) || ratioValue <= 0) return 0;
  const step = 100 / CASSETTE_TICK_COUNT;
  for (let threshold = step; threshold < 100; threshold += step) {
    if (ratioValue <= threshold) return threshold;
  }
  return 100;
}
