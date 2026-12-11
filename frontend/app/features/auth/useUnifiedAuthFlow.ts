import type { FormEvent } from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useT2Notice } from "~/hooks/useT2Notice";
import type { AuthChannel } from "~/lib/api/auth";
import { errorUserMessage, isApiError } from "~/lib/api-error";
import { getDeviceContext } from "~/lib/device-identity";
import { useAuthStore } from "~/stores/authStore";
import { useUiRequestOwner } from "~/hooks/useUiRequestOwner";

const contactKey = (value: string, kind: AuthChannel, purpose: UnifiedAuthIntent) =>
  JSON.stringify([kind, value.trim(), purpose]);

/** 统一入口的两步：先填联系方式，再填验证码。 */
export type UnifiedAuthStep = "target" | "code";
export type UnifiedAuthIntent = "login" | "register";

/** 从路由 state.from 取回登录后要去的站内地址；只接受本站路径，登录/注册页本身不算。 */
export function resolveRequestedPath(from: unknown) {
  return typeof from === "string"
    && from.startsWith("/")
    && !from.startsWith("//")
    && from !== "/"
    && from !== "/login"
    && from !== "/register"
    ? from
    : "/chat";
}

/**
 * 按用户选定的用途发码。兼容仍以 AUTH-1011 提示注册的服务端。
 * 验证成功后的跳转交给外层场景。
 */
export function useUnifiedAuthFlow(active = true, loginOnly = false, initialIntent: UnifiedAuthIntent = "login") {
  const sendCode = useAuthStore((state) => state.sendCode);
  const login = useAuthStore((state) => state.login);
  const register = useAuthStore((state) => state.register);
  const status = useAuthStore((state) => state.status);
  const [channel, setChannel] = useState<AuthChannel>("email");
  const [target, setTargetValue] = useState("");
  const [code, setCode] = useState("");
  const [userName, setUserName] = useState("");
  const [step, setStep] = useState<UnifiedAuthStep>("target");
  const [intent, setIntent] = useState<UnifiedAuthIntent>(loginOnly ? "login" : initialIntent);
  const [countdown, setCountdown] = useState(0);
  const [rememberDevice, setRememberDevice] = useState(false);
  const [codeError, setCodeError] = useState(false);
  const [sending, setSending] = useState(false);
  const { notice, showNotice, showError, clearNotice } = useT2Notice();
  const captureOwner = useUiRequestOwner(0);
  const submitInFlightRef = useRef<object | null>(null);
  const generation = useRef(0);
  const lifecycle = useRef({ live: true, active });
  lifecycle.current.active = active;
  const contact = useRef({ target, channel, intent });
  contact.current = { target, channel, intent };
  type CodeRequest = { generation: number; target: string; channel: AuthChannel; isOwner: () => boolean };
  const pending = useRef<CodeRequest | null>(null);
  const cooldowns = useRef(new Map<string, { until: number; generation: number }>());
  const previousOwner = useRef(captureOwner);
  if (previousOwner.current !== captureOwner) {
    generation.current += 1;
    pending.current = null;
    previousOwner.current = captureOwner;
  }
  const remaining = useCallback((value: string, kind: AuthChannel, purpose: UnifiedAuthIntent) => Math.max(0,
    Math.ceil(((cooldowns.current.get(contactKey(value, kind, purpose))?.until || 0) - Date.now()) / 1000)), []);

  /** 只停止接纳本地等待结果，不能撤回已经发给服务端的验证码发送。 */
  const invalidate = useCallback((resetStep = true) => {
    generation.current += 1;
    pending.current = null;
    submitInFlightRef.current = null;
    setSending(false);
    setCode("");
    setCodeError(false);
    clearNotice();
    if (resetStep) setStep("target");
  }, [clearNotice]);

  useLayoutEffect(() => {
    const mounted = lifecycle.current;
    mounted.live = true;
    return () => {
      mounted.live = false;
      generation.current += 1;
      pending.current = null;
    };
  }, []);
  useLayoutEffect(() => {
    invalidate();
    cooldowns.current.clear();
    setCountdown(0);
  }, [captureOwner, invalidate]);
  useLayoutEffect(() => { if (!active) invalidate(false); }, [active, invalidate]);

  const isLoading = status === "loading" || status === "hydrating";
  const trimmedTarget = target.trim();
  const canSendCode = active && trimmedTarget.length > 0 && countdown <= 0 && !isLoading && !sending;
  const canSubmit = trimmedTarget.length > 0 && code.trim().length === 6 && !isLoading;

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = window.setTimeout(() => setCountdown(remaining(target, channel, intent)), 1000);
    return () => window.clearTimeout(timer);
  }, [countdown, target, channel, intent, remaining]);

  function requestIsCurrent(request: CodeRequest) {
    return lifecycle.current.live && lifecycle.current.active && request.isOwner()
      && generation.current === request.generation && pending.current === request;
  }

  /** 按指定用途发码并进入验证码步骤。 */
  async function requestCode(purpose: UnifiedAuthIntent, request: CodeRequest) {
    const result = await sendCode(request.target, request.channel, purpose);
    // 陈旧结果仍可能真实发过码：只保留原地址内存冷却，不能切换新地址的页面。
    if (lifecycle.current.live && request.isOwner()) {
      const key = contactKey(request.target, request.channel, purpose);
      const newer = cooldowns.current.get(key);
      if (!newer || newer.generation <= request.generation) {
        cooldowns.current.set(key, {
          until: Date.now() + (result.cooldown_seconds || 60) * 1000, generation: request.generation,
        });
        const current = contact.current;
        if (contactKey(current.target, current.channel, current.intent) === key) {
          setCountdown(remaining(current.target, current.channel, current.intent));
        }
      }
    }
    if (!requestIsCurrent(request)) return;
    if (step === "target") setRememberDevice(purpose === "login");
    setIntent(purpose);
    setCountdown(remaining(request.target, request.channel, purpose));
    setCode("");
    setCodeError(false);
    setStep("code");
    clearNotice();
  }

  /** 发送或重发当前用途的验证码。 */
  async function handleSendCode() {
    if (!canSendCode || pending.current) return;
    const request = { generation: generation.current, target: trimmedTarget, channel, isOwner: captureOwner() };
    pending.current = request;
    setSending(true);
    try {
      try {
        await requestCode(intent, request);
      } catch (error) {
        if (!requestIsCurrent(request)) return;
        if (loginOnly || intent !== "login" || !(isApiError(error) && error.errorCode === "AUTH-1011")) throw error;
        await requestCode("register", request);
      }
    } catch (error) {
      if (!requestIsCurrent(request)) return;
      const smsUnavailable = request.channel === "sms" && isApiError(error) && error.errorCode === "AUTH-1012";
      if (smsUnavailable) showNotice("手机号注册即将开放，请先用邮箱");
      else showError(errorUserMessage(error, "验证码发送失败"));
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setSending(false);
      }
    }
  }

  /** 提交验证码；OTP 填满时会带着刚填完的值直接调用，避免读到旧 state。 */
  async function performSubmit(completedCode?: string) {
    const submissionCode = (completedCode ?? code).trim();
    if (
      step !== "code"
      || !active
      || trimmedTarget.length === 0
      || submissionCode.length !== 6
      || isLoading
      || submitInFlightRef.current
    ) return;

    if (intent === "register" && Array.from(userName.trim()).length > 64) {
      showError("昵称最多 64 个字符");
      return;
    }

    const ticket = {};
    const submittedGeneration = generation.current;
    const isOwner = captureOwner();
    submitInFlightRef.current = ticket;
    setCodeError(false);
    try {
      if (intent === "register") {
        await register({
          target: trimmedTarget,
          channel,
          code: submissionCode,
          user_name: userName.trim() || undefined,
          remember_device: rememberDevice,
        });
        return;
      }
      const deviceContext = rememberDevice ? getDeviceContext() : null;
      await login({
        target: trimmedTarget,
        channel,
        code: submissionCode,
        remember_device: rememberDevice,
        ...(deviceContext || {}),
      });
    } catch (error) {
      if (!lifecycle.current.live || !lifecycle.current.active || !isOwner()
          || submittedGeneration !== generation.current || submitInFlightRef.current !== ticket) return;
      setCodeError(true);
      showError(errorUserMessage(error, intent === "register" ? "注册失败" : "登录失败"));
    } finally {
      if (submitInFlightRef.current === ticket) submitInFlightRef.current = null;
    }
  }

  /** 表单回车：第一步发码，第二步提交。 */
  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (step === "target") await handleSendCode();
    else if (canSubmit) await performSubmit();
  }

  /** 回到第一步换一个联系方式。 */
  function backToTarget() {
    invalidate();
    setCountdown(remaining(target, channel, intent));
  }

  /** 修改地址即失效旧等待，即使 A→B→A 也不能把旧响应当作当前步骤。 */
  function setTarget(value: string) {
    if (value === contact.current.target) return;
    invalidate();
    contact.current = { target: value, channel, intent };
    setTargetValue(value);
    setCountdown(remaining(value, channel, intent));
  }

  /** 已实际发出的验证码可以继续填写，不为返回操作重复发送或绕过冷却。 */
  function resumeCode() {
    if (!active || remaining(target, channel, intent) <= 0 || isLoading || sending) return;
    setRememberDevice(intent === "login");
    setStep("code");
    setCode("");
    setCodeError(false);
    clearNotice();
  }

  function changeIntent(nextIntent: UnifiedAuthIntent) {
    if (loginOnly || nextIntent === intent) return;
    invalidate();
    contact.current = { target, channel, intent: nextIntent };
    setIntent(nextIntent);
    setCountdown(remaining(target, channel, nextIntent));
  }

  /** 切换联系方式时清空上一种方式的输入，避免邮箱被当成手机号显示。 */
  function changeChannel(nextChannel: AuthChannel) {
    if (nextChannel === channel) return;
    invalidate();
    contact.current = { target: "", channel: nextChannel, intent };
    setChannel(nextChannel);
    setTargetValue("");
    setCountdown(0);
  }

  return {
    channel, changeChannel, target, setTarget, code, setCode, userName, setUserName,
    step, intent, changeIntent, countdown, rememberDevice, setRememberDevice, codeError,
    isLoading, sending, canSendCode, canSubmit, notice, clearNotice,
    handleSendCode, handleSubmit, performSubmit, backToTarget, resumeCode,
    canResumeCode: countdown > 0,
  };
}
