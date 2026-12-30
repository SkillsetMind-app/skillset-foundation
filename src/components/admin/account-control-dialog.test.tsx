import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AccountControlDialog } from "@/components/admin/account-control-dialog";
import { I18nProvider, useTranslation } from "@/components/i18n/i18n-provider";
import { getDictionary, translate } from "@/lib/i18n/dictionaries";

const mocks = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), plan: vi.fn(), cancelPlan: vi.fn(), tell: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/data/account-controls", () => ({ getAccountControl: mocks.get, setAccountControl: mocks.set }));
vi.mock("@/lib/data/account-plan", () => ({ getAccountPlan: mocks.plan, cancelAccountPlan: mocks.cancelPlan }));
vi.mock("@/lib/data/account-notice", () => ({ sendSuspensionNotice: mocks.tell }));
const pro = { name: "Pro", openCharges: [{ amountMinor: 8900, currency: "usd" }] };
const active = { suspended: false, blockedEmail: null, isSelf: false };
const originalShow = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const originalClose = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");

function Language() {
  const { setLocale } = useTranslation();
  return <button onClick={() => setLocale("es")}>Spanish</button>;
}
function mount(locale: "en" | "es" = "en") {
  const onClose = vi.fn();
  render(<I18nProvider initialLocale={locale}><Language /><AccountControlDialog uid="user-2" label="person@example.test" onClose={onClose} /></I18nProvider>);
  return onClose;
}

/** The email to the person has no default: every suspension has to answer it. */
function tell(value = "none") {
  fireEvent.change(screen.getByRole("combobox"), { target: { value } });
}

/** Chrome's translator: every text node leaves and a <font> with the translation takes its place. */
function translatePage(root: Node) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    if (!text.data.trim()) continue;
    const font = document.createElement("font");
    font.textContent = `[pt] ${text.data}`;
    text.replaceWith(font);
  }
}

beforeEach(() => {
  mocks.get.mockResolvedValue(active);
  mocks.plan.mockResolvedValue(null);
  mocks.cancelPlan.mockResolvedValue([]);
  mocks.set.mockResolvedValue({ suspended: true, blockedEmail: "person@example.test", isSelf: false });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value() { this.setAttribute("open", ""); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value() { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); } });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  if (originalShow) Object.defineProperty(HTMLDialogElement.prototype, "showModal", originalShow);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  if (originalClose) Object.defineProperty(HTMLDialogElement.prototype, "close", originalClose);
  else Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

describe("AccountControlDialog", () => {
  it.each(["en", "es"] as const)("requires a choice, a reason and explicit confirmation in %s", async locale => {
    const t = (key: string) => translate(getDictionary(locale), `accountControls.${key}`);
    mount(locale);
    await screen.findByText(t("active"));
    expect(screen.getByRole("dialog", { name: t("title") })).toHaveClass("modal-panel", "modal-panel-scroll");
    // Nothing comes selected: the button asks for a choice and stays locked even with a reason.
    for (const radio of screen.getAllByRole("radio")) expect(radio).not.toBeChecked();
    fireEvent.change(screen.getByRole("textbox", { name: t("reason") }), { target: { value: "Documented operational reason" } });
    expect(screen.getByRole("button", { name: t("chooseAction") })).toBeDisabled();
    fireEvent.click(screen.getByRole("radio", { name: t("block") }));
    expect(screen.getByText(t("blockImpact"))).toBeVisible();
    fireEvent.change(screen.getByRole("textbox", { name: t("reason") }), { target: { value: "   " } });
    const confirm = screen.getByRole("button", { name: t("confirmBlock") });
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveClass("button-danger", "button-danger-solid");
    fireEvent.change(screen.getByRole("textbox", { name: t("reason") }), { target: { value: "Documented operational reason" } });
    // Still waiting for a decision about the email.
    expect(confirm).toBeDisabled();
    fireEvent.submit(confirm.closest("form")!);
    tell();
    expect(mocks.set).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.set).toHaveBeenCalledTimes(1));
    expect(mocks.set).toHaveBeenCalledWith("user-2", "block", "Documented operational reason");
    expect(await screen.findByText(t("saved"))).toBeVisible();
    // After the block the label says "blocked" in red, as in the table and the record.
    expect(screen.getByText(t("blocked"))).toHaveClass("status-chip--danger");
  });

  it.each([["suspend", "confirmSuspend"], ["block", "confirmBlock"]] as const)("can %s an account on a page translated by the browser", async (action, confirmKey) => {
    const t = (key: string) => translate(getDictionary("en"), `accountControls.${key}`);
    mount();
    await screen.findByText(t("active"));
    const dialog = screen.getByRole("dialog");
    translatePage(dialog);
    fireEvent.click(dialog.querySelector(`input[value="${action}"]`)!);
    translatePage(dialog);
    fireEvent.change(dialog.querySelector("textarea")!, { target: { value: "Fake account" } });
    tell();
    const confirm = dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    // The button says the chosen action, not the "Choose an action" it had before.
    expect(confirm).toHaveTextContent(`[pt] ${t(confirmKey)}`);
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    expect(await screen.findByText(t("saved"))).toBeVisible();
    expect(mocks.set).toHaveBeenCalledWith("user-2", action, "Fake account");
    expect(screen.getByText(t("blocked"))).toHaveClass("status-chip--danger");
    expect(dialog).not.toHaveTextContent(t("active"));
  });

  it("shows a suspended account without email block as amber suspended", async () => {
    mocks.get.mockResolvedValue({ suspended: true, blockedEmail: null, isSelf: false });
    mount();
    expect(await screen.findByText("Access suspended")).toHaveClass("status-chip--warning");
  });

  it("offers only the actions that change an active account and names the action on the button", async () => {
    const onClose = mount();
    await screen.findByText("Access enabled");
    expect(screen.queryByRole("radio", { name: "Restore access and email registration" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Suspend access" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Reason (required)" }), { target: { value: "Documented reason" } });
    tell();
    const confirm = screen.getByRole("button", { name: "Suspend access" });
    expect(confirm).toHaveClass("button-danger");
    expect(confirm).not.toHaveClass("button-danger-solid");
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.set).toHaveBeenCalledWith("user-2", "suspend", "Documented reason"));
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  function suspendWithReason(email?: string) {
    fireEvent.click(screen.getByRole("radio", { name: "Suspend access" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Documented reason" } });
    tell(email);
  }

  it("emails the chosen reason after the plan, never the internal one", async () => {
    mocks.plan.mockResolvedValue(pro);
    mocks.tell.mockResolvedValue("sent");
    mount();
    await screen.findByText("Access enabled");
    suspendWithReason("off_topic");
    await screen.findByRole("checkbox");
    fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
    expect(await screen.findByText("The person was told by email.")).toBeVisible();
    expect(mocks.tell).toHaveBeenCalledExactlyOnceWith("user-2", "off_topic");
    expect(mocks.cancelPlan.mock.invocationCallOrder[0]).toBeLessThan(mocks.tell.mock.invocationCallOrder[0]);
  });

  it("says when the email did not leave and lets it be sent again", async () => {
    mocks.tell.mockRejectedValueOnce(new Error("private provider details")).mockResolvedValueOnce("unconfirmed");
    mount();
    await screen.findByText("Access enabled");
    suspendWithReason("terms");
    fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
    expect(await screen.findByText(/The email was not sent/)).toBeVisible();
    // The suspension itself stands.
    expect(screen.getByText(/Account change saved/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Send the email again" }));
    expect(await screen.findByText(/never confirmed this email address/)).toBeVisible();
    expect(mocks.set).toHaveBeenCalledTimes(1);
  });

  it("tells nobody when the suspension fails or the choice was not to", async () => {
    mocks.set.mockRejectedValueOnce({ message: "private provider details" });
    mount();
    await screen.findByText("Access enabled");
    suspendWithReason("terms");
    fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
    await screen.findByRole("alert");
    tell("none");
    fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
    expect(await screen.findByText(/Account change saved/)).toBeVisible();
    expect(mocks.tell).not.toHaveBeenCalled();
  });

  it("cancels the plan with the suspension, after it, unless the box is unchecked", async () => {
    mocks.plan.mockResolvedValue(pro);
    mount();
    await screen.findByText("Access enabled");
    expect(screen.queryByRole("checkbox")).toBeNull();
    suspendWithReason();
    expect(await screen.findByRole("checkbox", { name: /Also cancel the Pro plan/ })).toBeChecked();
    expect(screen.getByText("$89.00")).toHaveAttribute("translate", "no");
    fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
    expect(await screen.findByText("Plan cancelled. It will not renew.")).toBeVisible();
    expect(mocks.cancelPlan).toHaveBeenCalledExactlyOnceWith("user-2");
    expect(mocks.set.mock.invocationCallOrder[0]).toBeLessThan(mocks.cancelPlan.mock.invocationCallOrder[0]);
    expect(screen.queryByRole("button", { name: "Cancel the plan" })).toBeNull();
    cleanup();

    mocks.cancelPlan.mockClear();
    mount();
    await screen.findByText("Access enabled");
    suspendWithReason();
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
    // Left out on purpose: the window keeps saying the plan is alive and offers the way out.
    expect(await screen.findByRole("button", { name: "Cancel the plan" })).toBeEnabled();
    expect(mocks.cancelPlan).not.toHaveBeenCalled();
  });

  it("keeps the plan when an already suspended account only gets its email blocked", async () => {
    mocks.get.mockResolvedValue({ suspended: true, blockedEmail: null, isSelf: false });
    mocks.plan.mockResolvedValue(pro);
    mount();
    await screen.findByRole("button", { name: "Cancel the plan" });
    fireEvent.click(screen.getByRole("radio", { name: "Suspend access and block email registration" }));
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Documented reason" } });
    fireEvent.click(screen.getByRole("button", { name: "Suspend and block email" }));
    await waitFor(() => expect(mocks.set).toHaveBeenCalledWith("user-2", "block", "Documented reason"));
    expect(await screen.findByRole("button", { name: "Cancel the plan" })).toBeEnabled();
    expect(mocks.cancelPlan).not.toHaveBeenCalled();
  });

  it("holds the way out until the plan answer arrives", async () => {
    let finish!: (left: typeof pro.openCharges) => void;
    mocks.plan.mockResolvedValue(pro);
    mocks.cancelPlan.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    mount();
    await screen.findByText("Access enabled");
    suspendWithReason();
    await screen.findByRole("checkbox");
    fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
    expect(await screen.findByRole("button", { name: "Done" })).toBeDisabled();
    await act(async () => { finish(pro.openCharges); });
    expect(screen.getByRole("button", { name: "Done" })).toBeEnabled();
    expect(screen.getByText(/could not be stopped/)).toBeVisible();
  });

  it("does not cancel the plan when the suspension fails", async () => {
    mocks.plan.mockResolvedValue(pro);
    mocks.set.mockRejectedValue({ message: "private provider details" });
    mount();
    await screen.findByText("Access enabled");
    suspendWithReason();
    await screen.findByRole("checkbox");
    fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not confirm the change");
    expect(mocks.cancelPlan).not.toHaveBeenCalled();
  });

  it("cancels the plan of someone already suspended, says what could not be stopped, and can retry", async () => {
    mocks.get.mockResolvedValue({ suspended: true, blockedEmail: "person@example.test", isSelf: false });
    mocks.plan.mockResolvedValue(pro);
    mocks.cancelPlan.mockRejectedValueOnce(new Error("private provider details"));
    mocks.cancelPlan.mockResolvedValueOnce(pro.openCharges);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel the plan" }));
    expect(await screen.findByText("The plan was not cancelled. Try again, or cancel it in Stripe.")).toBeVisible();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel the plan" }));
    expect(await screen.findByText("Plan cancelled. It will not renew.")).toBeVisible();
    expect(screen.getByText(/could not be stopped/).parentElement).toHaveTextContent("$89.00");
    expect(screen.queryByText(/The plan was not cancelled/)).toBeNull();
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("says when the plan could not be read and still lets the account be suspended", async () => {
    mocks.plan.mockRejectedValue(new Error("offline"));
    mount();
    expect(await screen.findByText(/Could not check whether this account has a paid plan/)).toBeVisible();
    suspendWithReason();
    fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
    await waitFor(() => expect(mocks.set).toHaveBeenCalledTimes(1));
    expect(mocks.cancelPlan).not.toHaveBeenCalled();
  });

  it("restores with the old-session warning and never performs a write on open", async () => {
    mocks.get.mockResolvedValue({ suspended: true, blockedEmail: "person@example.test", isSelf: false });
    mount();
    const restore = await screen.findByRole("radio", { name: "Restore access and email registration" });
    expect(screen.getByText("Access suspended, email blocked")).toHaveClass("status-chip--danger");
    expect(restore).not.toBeChecked();
    expect(screen.queryByRole("radio", { name: "Suspend access" })).toBeNull();
    fireEvent.click(restore);
    expect(screen.getByText(/old sessions remain invalid/)).toBeVisible();
    expect(mocks.set).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("textbox", { name: "Reason (required)" }), { target: { value: "Reviewed restriction" } });
    fireEvent.click(screen.getByRole("button", { name: "Restore access" }));
    await waitFor(() => expect(mocks.set).toHaveBeenCalledWith("user-2", "restore", "Reviewed restriction"));
  });

  it("cancel closes without writing", async () => {
    const onClose = mount();
    await screen.findByText("Access enabled");
    fireEvent.click(screen.getByRole("radio", { name: "Suspend access" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("does not offer a self-lockout", async () => {
    mocks.get.mockResolvedValue({ ...active, isSelf: true });
    mount();
    expect(await screen.findByText("You cannot change your own account access.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Choose an action" })).toBeDisabled();
    for (const radio of screen.getAllByRole("radio")) expect(radio).toBeDisabled();
    expect(screen.getByRole("textbox")).toBeDisabled();
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("keeps pending changes bound to the target and blocks duplicate submits and Escape", async () => {
    let finish!: (value: typeof active) => void;
    mocks.set.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const onClose = mount();
    await screen.findByText("Access enabled");
    fireEvent.click(screen.getByRole("radio", { name: "Suspend access" }));
    const reason = screen.getByRole("textbox");
    fireEvent.change(reason, { target: { value: "Documented reason" } });
    tell();
    fireEvent.submit(reason.closest("form")!);
    fireEvent.submit(reason.closest("form")!);
    expect(mocks.set).toHaveBeenCalledTimes(1);
    expect(reason).toBeDisabled();
    const cancel = new Event("cancel", { bubbles: false, cancelable: true });
    fireEvent(screen.getByRole("dialog"), cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Spanish" }));
    await act(async () => { finish(active); });
    expect(await screen.findByText(translate(getDictionary("es"), "accountControls.saved"))).toBeVisible();
  });

  it("hides provider diagnostics and keeps the reason when a write fails", async () => {
    mocks.set.mockRejectedValue({ message: "private provider details" });
    mount();
    await screen.findByText("Access enabled");
    suspendWithReason();
    fireEvent.click(screen.getByRole("button", { name: "Suspend access" }));
    expect(await screen.findByRole("alert")).not.toHaveTextContent("private provider");
    expect(screen.getByRole("textbox")).toHaveValue("Documented reason");
    expect(screen.queryByText("Account change saved and recorded in the audit log.")).not.toBeInTheDocument();
  });

  it("cannot act when status/MFA is unavailable, and retry only reads", async () => {
    mocks.get.mockRejectedValueOnce({ message: "ACCOUNT_CONTROL_ADMIN_MFA_REQUIRED" });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("two-factor authentication");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: translate(getDictionary("en"), "authFlow.loading.retry") }));
    await screen.findByText("Access enabled");
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(mocks.set).not.toHaveBeenCalled();
  });
});
