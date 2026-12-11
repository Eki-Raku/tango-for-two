import type { AuthChannel, AuthUserProfile } from "~/lib/api";
import { ThemedDialog } from "~/components/ui/themed-dialog";
import { T2Label } from "~/components/ui/t2-label";
import { T2Input } from "~/components/ui/t2-input";
import { T2Button } from "~/components/ui/t2-button";

type Props = {
  canManage: boolean;
  currentUser: AuthUserProfile | null | undefined;
  contactChannel: AuthChannel | null;
  contactTarget: string;
  contactCode: string;
  contactCodeSent: boolean;
  contactCooldown: number;
  contactError: string;
  contactBusy: boolean;
  setContactChannel: (value: AuthChannel | null) => void;
  setContactTarget: (value: string) => void;
  setContactCode: (value: string) => void;
  setContactCodeSent: (value: boolean) => void;
  setContactError: (value: string) => void;
  setDeleteContactChannel: (value: AuthChannel | null) => void;
  verifyContact: () => Promise<void>;
  sendContactCode: () => Promise<void>;
};

/** 展示受控的联系方式与验证码表单，提交和状态变化交回个人页。 */
export function ProfileContactDialog({
  canManage, currentUser, contactChannel, contactTarget, contactCode, contactCodeSent,
  contactCooldown, contactError, contactBusy, setContactChannel, setContactTarget,
  setContactCode, setContactCodeSent, setContactError, setDeleteContactChannel,
  verifyContact, sendContactCode,
}: Props) {
  const savedTarget = contactChannel === "email"
    ? currentUser?.email || ""
    : contactChannel === "sms"
      ? currentUser?.phone || ""
      : "";
  const dirty = Boolean(contactChannel) && (contactCodeSent ? Boolean(contactCode) : contactTarget !== savedTarget);

  return (
      <ThemedDialog
        open={Boolean(contactChannel) && canManage}
        dirty={dirty}
        title={contactChannel === "email" ? "更新邮箱" : currentUser?.phone ? "更新手机号" : "绑定手机号"}
        confirmLabel={contactCodeSent ? "确认更新" : contactCooldown > 0 ? `${contactCooldown}s 后可发送` : "发送验证码"}
        busy={contactBusy}
        confirmDisabled={!contactCodeSent && contactCooldown > 0}
        onConfirm={() => void (contactCodeSent ? verifyContact() : sendContactCode())}
        onClose={() => setContactChannel(null)}
      >
        <div className="grid gap-4">
          <T2Label className="grid gap-2 text-sm">
            <span>{contactChannel === "email" ? "邮箱" : "手机号"} <span className="text-destructive">*</span></span>
            <T2Input
              value={contactTarget}
              type={contactChannel === "email" ? "email" : "tel"}
              onChange={(event) => { setContactTarget(event.target.value); setContactError(""); }}
              disabled={contactCodeSent || contactBusy}
              aria-invalid={Boolean(contactError && !contactCodeSent)}
              className={contactError && !contactCodeSent ? "border-destructive ring-2 ring-destructive/20" : ""}
            />
          </T2Label>
          {contactCodeSent ? (
            <T2Label className="grid gap-2 text-sm">
              <span>验证码 <span className="text-destructive">*</span></span>
              <T2Input
                inputMode="numeric"
                autoComplete="one-time-code"
                disabled={contactBusy}
                maxLength={6}
                value={contactCode}
                onChange={(event) => setContactCode(event.target.value.replace(/\D/g, ""))}
                aria-invalid={Boolean(contactError)}
                className={contactError ? "border-destructive ring-2 ring-destructive/20" : ""}
              />
            </T2Label>
          ) : null}
          {contactCodeSent ? <div className="flex flex-wrap justify-between gap-2">
            <T2Button type="button" variant="ghost" size="sm" disabled={contactBusy} onClick={() => { setContactCodeSent(false); setContactCode(""); setContactError(""); }}>修改{contactChannel === "email" ? "邮箱" : "手机号"}</T2Button>
            <T2Button type="button" variant="ghost" size="sm" disabled={contactBusy || contactCooldown > 0} onClick={() => void sendContactCode()}>{contactCooldown > 0 ? `${contactCooldown}s 后重发` : "重新发送"}</T2Button>
          </div> : null}
          {currentUser?.email && currentUser?.phone && contactChannel ? <T2Button variant="ghost" disabled={contactBusy} className="justify-start text-destructive" onClick={() => setDeleteContactChannel(contactChannel)}>解绑{contactChannel === "email" ? "邮箱" : "手机号"}</T2Button> : null}
          {contactError ? <p className="text-xs text-destructive">{contactError}</p> : null}
        </div>
      </ThemedDialog>

  );
}
