import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BillingTabs } from "./billing-tabs";
import { PlansPanel } from "./plans-panel";
import { I18nProvider, useTranslation } from "@/components/i18n/i18n-provider";
import type { Order } from "@/domain/order";
import { getDictionary, translate } from "@/lib/i18n/dictionaries";
import { wholeText } from "@/components/shared/amounts-test-helpers";

const mocks = vi.hoisted(() => ({
  user: { uid: "learner-1", roles: ["student"] }, authStatus: "authenticated", tab: "overview", orders: [] as Order[], profile: { currentPlanId: "free", stripeCustomerId: "customer-test" },
  refund: vi.fn(), portal: vi.fn(), replace: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), replace: mocks.replace }), useSearchParams: () => new URLSearchParams({ tab: mocks.tab }) }));
vi.mock("@/components/auth/auth-provider", () => ({ useAuth: () => ({ status: mocks.authStatus, user: mocks.user }) }));
vi.mock("@/lib/data/orders", () => ({ subscribeToUserOrders: (_uid: string, next: (rows: Order[]) => void) => { next(mocks.orders); return vi.fn(); } }));
vi.mock("@/lib/data/user-profiles", () => ({ subscribeToUserProfile: (_uid: string, next: (profile: typeof mocks.profile) => void) => { next(mocks.profile); return vi.fn(); } }));
vi.mock("@/lib/payments/billing", () => ({
  openBillingPortal: mocks.portal, requestOrderRefund: mocks.refund, isCheckoutClientConfigured: () => true,
  // Trial already used: the cards offer a plain upgrade.
  fetchPlanBillingState: () => Promise.resolve({ trialEligible: false, subscription: null }), cancelPlanSubscription: vi.fn(),
}));
vi.mock("@/components/account/upgrade-modal", () => ({ UpgradeModal: () => null }));

function Language() {
  const { setLocale } = useTranslation();
  return <button onClick={() => setLocale("en")}>English</button>;
}
function mount(children: React.ReactNode) {
  return render(<I18nProvider initialLocale="es"><Language />{children}</I18nProvider>);
}
const order: Order = {
  id: "order-1", userId: "learner-1", courseId: "course-1", courseSlug: "course", courseTitle: "Original $& course title",
  amountMinor: 1950, currency: "USD", platformFeeBps: 1000, status: "paid", provider: "stripe", checkoutSessionId: null, paymentIntentId: null,
  createdAt: "2026-09-01T12:00:00Z", receiptUrl: "https://example.com/receipt",
};
beforeEach(() => { vi.clearAllMocks(); mocks.authStatus = "authenticated"; mocks.tab = "overview"; mocks.orders = []; mocks.user.roles = ["student"]; mocks.refund.mockResolvedValue(undefined); mocks.portal.mockResolvedValue(undefined); });
afterEach(cleanup);

describe("billing locale with real dictionaries", () => {
  // The page is server-rendered and serves learner and creator: the text does not mention a creator plan.
  it("keeps the billing page copy neutral for learners", () => {
    for (const locale of ["en", "es"] as const) {
      const dictionary = getDictionary(locale);
      const description = translate(dictionary, "accountBillingPage.description");
      expect(description).not.toMatch(/SkillsetMind|Payouts|Pagos e impuestos/);
      expect(description).toContain(locale === "en"
        ? "Payment methods and invoices live in your secure Stripe portal."
        : "Los métodos de pago y las facturas están en tu portal seguro de Stripe.");
    }
    expect(translate(getDictionary("en"), "accountBillingPage.eyebrow")).toBe("Purchases & receipts");
    expect(translate(getDictionary("es"), "accountBillingPage.eyebrow")).toBe("Compras y recibos");
  });

  it("translates overview and navigation without changing route keys", () => {
    mount(<BillingTabs />);
    expect(screen.getByRole("tablist", { name: "Secciones de facturación" })).toBeTruthy();
    expect(screen.getByText("Gasto total")).toBeTruthy();
    // Each number once: the count lives only on the "Cursos comprados" row.
    expect(within(screen.getByText("Cursos comprados").parentElement!).getByText("0")).toBeTruthy();
    expect(screen.queryByText(/^\d+ cursos? comprados?$/)).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Compras" }));
    expect(mocks.replace).toHaveBeenCalledWith("/account/billing?tab=purchases", { scroll: false });
  });

  it("translates empty purchases and payment methods", () => {
    mocks.tab = "purchases";
    const first = mount(<BillingTabs />);
    expect(screen.getByRole("heading", { name: "Aún no tienes compras." })).toBeTruthy();
    // Sem a etiqueta "VACÍO" no ambar de pendente.
    expect(screen.queryByText("Vacío")).toBeNull();
    first.unmount();
    mocks.tab = "payment-methods";
    mount(<BillingTabs />);
    expect(screen.getByRole("heading", { name: "Gestionados de forma segura por Stripe." })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Gestionar métodos de pago" })).toBeTruthy();
  });

  // Loading: skeleton in the shape of the tab, with the phrase only for the screen reader.
  it.each([
    ["overview", "Cargando el resumen de facturación..."],
    ["purchases", "Cargando tus compras..."],
    ["payment-methods", "Cargando tus métodos de pago..."],
  ])("shows a skeleton announced as loading on %s", (tab, label) => {
    mocks.authStatus = "loading"; mocks.tab = tab;
    mount(<BillingTabs />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(label);
    expect(status.querySelector(".sr-only")).toHaveTextContent(label);
    expect(status.querySelector("[aria-hidden='true'].animate-pulse")).not.toBeNull();
  });

  it("keeps course text and refund identity while translating confirmation and success", async () => {
    mocks.tab = "purchases"; mocks.orders = [order];
    mount(<BillingTabs />);
    expect(screen.getByText(order.courseTitle)).toBeTruthy();
    expect(screen.getByText(new Intl.NumberFormat("es", { style: "currency", currency: "USD" }).format(19.5), { normalizer: (text) => text })).toBeTruthy();
    expect(screen.getByRole("link", { name: /Ver recibo/ }).getAttribute("href")).toBe(order.receiptUrl);
    fireEvent.click(screen.getByRole("button", { name: "Solicitar un reembolso" }));
    const modal = screen.getByRole("dialog", { name: "Solicitar un reembolso" });
    expect(document.activeElement).toBe(modal);
    fireEvent.click(within(modal).getByRole("button", { name: "Solicitar reembolso" }));
    await screen.findByText("Reembolso solicitado");
    expect(mocks.refund).toHaveBeenCalledWith("learner-1__course-1");
    expect(within(modal).getByText(order.courseTitle)).toBeTruthy();
    fireEvent.click(within(modal).getByRole("button", { name: "Listo" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // The X in the header is the Cancel: it closes without asking anything and disappears while the
  // request is being sent (the Cancel locks at that point).
  it("closes the refund dialog from the X without requesting, and nothing closes it while submitting", async () => {
    mocks.tab = "purchases"; mocks.orders = [order];
    let finish!: () => void;
    mocks.refund.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    mount(<BillingTabs />);

    fireEvent.click(screen.getByRole("button", { name: "Solicitar un reembolso" }));
    let modal = screen.getByRole("dialog", { name: "Solicitar un reembolso" });
    expect(within(modal).getByRole("button", { name: "Cerrar" })).toHaveClass("button-icon");
    fireEvent.click(within(modal).getByRole("button", { name: "Cerrar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.refund).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Solicitar un reembolso" }));
    modal = screen.getByRole("dialog", { name: "Solicitar un reembolso" });
    fireEvent.click(within(modal).getByRole("button", { name: "Solicitar reembolso" }));
    expect(within(modal).getByRole("button", { name: "Cancelar" })).toBeDisabled();
    expect(within(modal).queryByRole("button", { name: "Cerrar" })).toBeNull();
    // Esc and a click on the backdrop (the dialog's own layer) do not close it either.
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(modal);
    expect(screen.getByRole("dialog", { name: "Solicitar un reembolso" })).toBe(modal);
    await act(async () => finish());
    expect(await within(modal).findByRole("button", { name: "Cerrar" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  // A-15 / A-22 / C-12: asking for money back is an outline button of
  // 44px (it was a 24px gold link), the receipt has a 44px target, and the page
  // behind stops scrolling while the dialog is open.
  it("refund trigger is a 44px outline button and the page behind stops scrolling", () => {
    mocks.tab = "purchases"; mocks.orders = [order];
    mount(<BillingTabs />);
    const trigger = screen.getByRole("button", { name: "Solicitar un reembolso" });
    expect(trigger).toHaveClass("button-outline");
    expect(trigger.className).not.toContain("accent");
    expect(screen.getByRole("link", { name: /Ver recibo/ })).toHaveClass("min-h-11");

    fireEvent.click(trigger);
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("");
  });

  // The number the learner sends to support when "I bought it and did not get access".
  it("shows the short order ID with a copy button in My purchases", () => {
    mocks.tab = "purchases"; mocks.orders = [{ ...order, id: "9b1d4e2a-0c3f-4a5b-8d6e-7f8091a2b3c4" }];
    mount(<BillingTabs />);
    expect(screen.getByText("ID del pedido")).toBeTruthy();
    expect(screen.getByText("9B1D4E2A")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copiar 9B1D4E2A" })).toBeTruthy();
  });

  it("relocalizes a policy rejection without retrying or inventing eligibility", async () => {
    mocks.tab = "purchases"; mocks.orders = [order];
    mocks.refund.mockRejectedValue(new Error("The automatic refund window has ended."));
    mount(<BillingTabs />);
    fireEvent.click(screen.getByRole("button", { name: "Solicitar un reembolso" }));
    fireEvent.click(screen.getByRole("button", { name: "Solicitar reembolso" }));
    await screen.findByText("El plazo para solicitar un reembolso automático ha finalizado.");
    fireEvent.click(screen.getByRole("button", { name: "English" }));
    expect(screen.getByText("The automatic refund window has ended.")).toBeTruthy();
    expect(mocks.refund).toHaveBeenCalledTimes(1);
  });

  it("keeps provider errors private and offers retry in the chosen language", async () => {
    mocks.portal.mockRejectedValue(new Error("private transport details"));
    mount(<BillingTabs />);
    fireEvent.click(screen.getByRole("button", { name: "Abrir el portal de Stripe" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("No pudimos abrir el portal"));
    expect(screen.queryByText("private transport details")).toBeNull();
    expect(screen.getByRole("button", { name: "Abrir el portal de Stripe" })).toHaveProperty("disabled", false);
  });

  // A learner saw the creator's plan: a Subscription tab and "Active
  // subscription: Free" next to the courses they bought.
  it("a learner sees what they bought, with no creator plan", () => {
    mount(<BillingTabs />);
    expect(screen.queryByRole("tab", { name: "Suscripción" })).toBeNull();
    expect(screen.queryByText("Acceso actual")).toBeNull();
    expect(screen.queryByText("Suscripción de Stripe")).toBeNull();
    expect(screen.queryByText(/suscripción Free/i)).toBeNull();
    expect(screen.getByText("Cursos comprados")).toBeTruthy();
    cleanup();
    // An old link straight to the plans tab lands on the overview instead.
    mocks.tab = "subscriptions";
    mount(<BillingTabs />);
    expect(screen.queryByText("Plan actual:")).toBeNull();
    expect(screen.getByText("Gasto total")).toBeTruthy();
  });

  it("a teacher keeps the Subscription tab and the plan line", () => {
    mocks.user.roles = ["student", "teacher"];
    mount(<BillingTabs />);
    expect(screen.getByRole("tab", { name: "Suscripción" })).toBeTruthy();
    expect(screen.getByText("Acceso actual")).toBeTruthy();
    expect(screen.getByText("Suscripción de Stripe")).toBeTruthy();
    cleanup();
    mocks.tab = "subscriptions";
    mount(<BillingTabs />);
    expect(screen.getByText("Plan actual:")).toBeTruthy();
  });

  it("translates plans and their existing pricing highlights without changing cycle", async () => {
    mount(<PlansPanel />);
    expect(screen.getByText("Plan actual:")).toBeTruthy();
    // The app's own segmented selector (PeriodTabs): group with aria-pressed.
    expect(screen.getByRole("group", { name: "Ciclo de facturación" })).toBeTruthy();
    const annual = screen.getByRole("button", { name: /^Anual/ });
    fireEvent.click(annual);
    expect(annual.getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findByRole("button", { name: "Mejorar a Pro" })).toBeTruthy();
    expect(screen.getByText("0% de comisión en Pro. El procesamiento de tarjetas de Stripe se sigue aplicando.")).toBeTruthy();
    expect(screen.getByText(wholeText(/^\$890 al año, desde hoy\. Se renueva automáticamente/))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "English" }));
    expect(screen.getByRole("button", { name: /^Yearly/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("0% commission on Pro. Card processing by Stripe still applies.")).toBeTruthy();
    expect(screen.getByText(wholeText(/^\$890\/year, starting today\./))).toBeTruthy();
  });
});
