import { motion, useReducedMotion } from "framer-motion";
import { publicBrand } from "~/branding/publicBrand";

/**
 * Game-themed splash screen shown during auth hydration.
 * Minimal, atmospheric — a brief transition, not a full splash page.
 */
export default function AppSplashScreen() {
  const reducedMotion = useReducedMotion();

  return (
    <div
      className="relative flex h-[100dvh] flex-col items-center justify-center gap-6 bg-[image:var(--hero-mesh-bg)] px-6"
      aria-busy="true"
      aria-label="正在加载"
    >
      {/* ── Logo ── */}
      <motion.div
        className="relative z-10 flex flex-col items-center gap-5"
        initial={reducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.92 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: reducedMotion ? 0.1 : 0.6, ease: [0.22, 1, 0.36, 1] }}
      >
                <div className="relative flex items-center justify-center">
          <motion.img
            src={publicBrand.logo_path}
            alt={publicBrand.public_name}
            className="relative z-10 h-16 w-16"
            initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: reducedMotion ? 0.1 : 0.5, delay: reducedMotion ? 0 : 0.15, ease: "easeOut" }}
          />
        </div>

        {/* Brand wordmark */}
        <motion.span
          className="text-lg font-semibold tracking-[0.28em] text-foreground/80"
          initial={reducedMotion ? { opacity: 1 } : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: reducedMotion ? 0.1 : 0.4, delay: reducedMotion ? 0 : 0.3 }}
        >
          {publicBrand.short_name.toUpperCase()}
        </motion.span>
      </motion.div>

      {/* ── Loading dots ── */}
      <motion.div
        className="flex items-center gap-1.5"
        initial={reducedMotion ? { opacity: 1 } : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ duration: reducedMotion ? 0.1 : 0.3, delay: reducedMotion ? 0 : 0.5 }}
        aria-hidden="true"
      >
        {[0, 1, 2].map((i) => (
          <motion.span
            key={i}
            className="h-1.5 w-1.5 bg-[var(--t2-ink-2)]"
            animate={
              reducedMotion
                ? { opacity: 0.5 }
                : { opacity: [0.3, 1, 0.3] }
            }
            transition={
              reducedMotion
                ? { duration: 0.2 }
                : { duration: 1.2, repeat: Infinity, ease: "easeInOut", delay: i * 0.2 }
            }
          />
        ))}
      </motion.div>
    </div>
  );
}
