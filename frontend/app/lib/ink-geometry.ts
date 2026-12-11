/** 三层不同频率的正弦叠加成墨边起伏；随时间缓慢漂移，避免边缘像齿轮一样僵硬。 */
export function createEdgeNoise() {
  const layers = [3, 5, 9, 14].map((frequency, index) => ({
    frequency,
    phase: Math.random() * Math.PI * 2,
    drift: (Math.random() - 0.5) * 3,
    weight: [0.5, 0.28, 0.15, 0.07][index],
  }));
  return (angle: number, t: number) => layers.reduce(
    (sum, layer) => sum + layer.weight * Math.sin(angle * layer.frequency + layer.phase + layer.drift * t), 0);
}

