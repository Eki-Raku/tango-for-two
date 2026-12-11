import { T2Label } from "~/components/ui/t2-label";
import { ArrowLeft, Mail, Smartphone } from "lucide-react";
import { useEffect, useRef } from "react";

import { T2Button } from "~/components/ui/t2-button";
import { T2Checkbox } from "~/components/ui/t2-checkbox";
import { T2Input } from "~/components/ui/t2-input";
import { T2OtpInput } from "~/components/ui/t2-otp-input";
import { T2Toast } from "~/components/ui/t2-toast";
import { cn } from "~/lib/utils";
import { useUnifiedAuthFlow, type UnifiedAuthIntent } from "./useUnifiedAuthFlow";

const CHANNEL_OPTIONS = [
  { channel: "email" as const, label: "邮箱", icon: Mail },
  { channel: "sms" as const, label: "手机", icon: Smartphone },
];

type UnifiedAuthFormProps = {
  /** 表单可见时将焦点送入首个输入框。 */
  active: boolean;
  /** 返回开屏正面。 */
  onBack?: () => void;
  loginOnly?: boolean;
  initialIntent?: UnifiedAuthIntent;
};

export function UnifiedAuthForm({ active, onBack, loginOnly = false, initialIntent }: UnifiedAuthFormProps) {
  const flow = useUnifiedAuthFlow(active, loginOnly, initialIntent);
  const { channel, target, code, step, intent, countdown, isLoading, notice, clearNotice, performSubmit } = flow;
  const formRef = useRef<HTMLFormElement | null>(null);
  const isEmail = channel === "email";

  useEffect(() => {
    if (!active) return;
    // 表单进入后再聚焦，避免进入过渡触发浏览器滚动。
    const timer = window.setTimeout(() => {
      formRef.current?.querySelector<HTMLInputElement>(step === "code" ? 'input[autocomplete="one-time-code"]' : "input:not([disabled])")?.focus({ preventScroll: true });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [active, step, intent]);

  return (
    <>
      <T2Toast message={notice.message} tone={notice.tone} onDismiss={clearNotice} />
      <h2 id="auth-title" className="t2-envelope-back-title">
        {step === "code" ? "输入验证码" : loginOnly ? "登录管台" : intent === "register" ? "注册账号" : "登录或注册"}
      </h2>
      <p className="t2-envelope-back-lede">
        {step === "target"
          ? intent === "register" ? "验证联系方式后创建账号。" : "使用已有账号登录。"
          : `验证码请求已受理，请查收 ${target.trim()}`}
      </p>

      <form ref={formRef} className="t2-envelope-form" onSubmit={flow.handleSubmit} noValidate>
        {step === "target" ? (
          <div key="step-target" className="t2-envelope-step">
            <div className="t2-envelope-channel" role="group" aria-label="验证方式">
              {CHANNEL_OPTIONS.map((item) => {
                const Icon = item.icon;
                const selected = channel === item.channel;
                return (
                  <T2Button
                    key={item.channel}
                    type="button"
                    variant={selected ? "default" : "ghost"}
                    aria-pressed={selected}
                    onClick={() => flow.changeChannel(item.channel)}
                    className={cn("h-10", !selected && "text-[var(--t2-ink-2)]")}
                  >
                    <Icon className="size-4" />
                    {item.label}
                  </T2Button>
                );
              })}
            </div>
            <T2Label className="t2-envelope-field">
              {isEmail ? "邮箱" : "手机号"}
              <T2Input
                value={target}
                type={isEmail ? "email" : "tel"}
                inputMode={isEmail ? "email" : "tel"}
                autoComplete={isEmail ? "email" : "tel"}
                placeholder={isEmail ? "you@example.com" : "+8613800138000"}
                onChange={(event) => flow.setTarget(event.target.value)}
              />
            </T2Label>
            <T2Button type="submit" size="lg" disabled={!flow.canSendCode} className="w-full">
              {flow.sending ? "发送中…" : countdown > 0 ? `发送验证码（${countdown}s）` : "发送验证码"}
            </T2Button>
            {flow.canResumeCode && <T2Button type="button" variant="link" onClick={flow.resumeCode} disabled={isLoading || flow.sending}>
              已有验证码，继续验证
            </T2Button>}
          </div>
        ) : (
          <div key="step-code" className="t2-envelope-step">
            {intent === "register" && (
              <T2Label className="t2-envelope-field">
                昵称
                <T2Input
                  value={flow.userName}
                  type="text"
                  autoComplete="nickname"
                  placeholder="可不填"
                  onChange={(event) => flow.setUserName(event.target.value)}
                />
              </T2Label>
            )}
            <div className="flex justify-center py-1">
              <T2OtpInput
                value={code}
                onChange={flow.setCode}
                onComplete={(completedCode) => {
                  if (intent === "login" && target.trim().length > 0 && !isLoading) {
                    void performSubmit(completedCode);
                  }
                }}
                autoFocus={false}
                disabled={isLoading}
                error={flow.codeError}
              />
            </div>
            <T2Label className="t2-envelope-check">
                <T2Checkbox
                  checked={flow.rememberDevice}
                  onCheckedChange={flow.setRememberDevice}
                  aria-label="记住此设备"
                />
                <span>信任此设备，30 天免验证</span>
            </T2Label>
            {intent === "register" && <T2Button type="submit" size="lg" disabled={!flow.canSubmit} className="w-full">
              {isLoading ? "注册中…" : "确认注册"}
            </T2Button>}
            <div className="t2-envelope-row">
              <T2Button type="button" variant="link" onClick={flow.backToTarget} disabled={isLoading}>
                更换邮箱或手机号
              </T2Button>
              <T2Button
                type="button"
                variant="link"
                disabled={countdown > 0 || isLoading || flow.sending}
                onClick={flow.handleSendCode}
              >
                {countdown > 0 ? `重新发送（${countdown}s）` : "重新发送验证码"}
              </T2Button>
            </div>
          </div>
        )}
      </form>

      <div className="t2-envelope-row">
        {onBack && <T2Button type="button" variant="ghost" className="t2-envelope-back-close" onClick={onBack}>
          <ArrowLeft className="size-4" />
          返回
        </T2Button>}
        {!loginOnly && <T2Button type="button" variant="link" className="mt-2" disabled={isLoading}
          onClick={() => flow.changeIntent(intent === "register" ? "login" : "register")}>
          {intent === "register" ? "使用已有账号登录" : "注册新账号"}
        </T2Button>}
      </div>
    </>
  );
}
