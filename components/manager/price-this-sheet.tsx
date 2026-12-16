"use client";

import { useMemo, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Check, ChevronDown, Copy, ExternalLink, FileText, Loader2, MessageCircle, TriangleAlert, X } from "lucide-react";

import { approveQuotePrice, createQuoteEstimate, type QuoteRequestListItem } from "@/lib/actions/quote-requests";
import type { ItemResult, QuoteOption } from "@/lib/pricing/prime-pricing-engine";
import {
  MARKUP_HELP,
  MATERIAL_KEYS,
  MATERIAL_LABELS,
  PRICING_PRODUCT_LABELS,
  SHEET_NAMES,
  DIM_LABELS,
  derivedFlatSize,
  flatSizeText,
  isBoxOrBag,
  buildCustomerMessage,
  buildEstimateLines,
  buildRow,
  priceQuote,
  whatsappLinkWithText,
  withProduct,
  type CutMode,
  type PriceRow,
} from "@/lib/pricing/price-this";
import { QUOTE_PRODUCT_KEYS, type QuoteProductKey } from "@/lib/quote-requests/products";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Sheet, SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

/**
 * "Price this" — prices a quote request with the shop's pricing engine.
 * Arabic / RTL on purpose (the pricer works in Arabic, and everything here
 * ends up in an Arabic message); the rest of the manager UI stays English.
 * Nothing is ever sent automatically: copy, WhatsApp and the QuickBooks
 * estimate are each an explicit tap.
 */

const kwd = (n: number) => n.toFixed(3);

const selectClass =
  "h-11 w-full rounded-xl border border-input bg-muted/40 px-3 text-sm text-foreground outline-none transition-colors focus:border-secondary focus:ring-2 focus:ring-ring/40";

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <span className="text-xs font-semibold text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

function Segmented<T extends string | number>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid h-11 grid-flow-col auto-cols-fr gap-1 rounded-xl bg-muted/40 p-1">
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "rounded-lg px-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === option.value ? "bg-secondary text-secondary-foreground" : "text-muted-foreground hover:text-foreground"
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const CUT_LABELS: Record<CutMode, string> = { manual: "قص يدوي", diecut: "دايكت", none: "بدون قص" };

function RowEditor({
  row,
  index,
  total,
  error,
  item,
  onChange,
}: {
  row: PriceRow;
  index: number;
  total: number;
  error: string | null;
  /** The engine's result for this row, when it priced — for the pieces-per-sheet hint. */
  item: ItemResult | null;
  onChange: (row: PriceRow) => void;
}) {
  const set = <K extends keyof PriceRow>(key: K, value: PriceRow[K]) => onChange({ ...row, [key]: value });
  const boxOrBag = row.mode === "flat" && isBoxOrBag(row.product);
  const dimLabels = DIM_LABELS[row.product === "box" ? "box" : "paper_bag"];
  // "متقدم" is collapsed unless something in it is set, or the engine couldn't fit the size and the way out lives there.
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const advancedShown =
    advancedOpen || error?.includes("أفراخ الديجيتال") === true || row.forceSheet !== "" || row.forceUps !== "" || row.flatOverride !== "";
  const flat = derivedFlatSize(row);

  return (
    <li className="flex flex-col gap-3 rounded-2xl border border-border bg-muted/20 p-4">
      <div className="flex items-center gap-3">
        {total > 1 && (
          <span dir="ltr" className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-bold tabular-nums">
            {index + 1}
          </span>
        )}
        <select
          aria-label="المنتج"
          className={selectClass}
          value={row.product}
          onChange={(e) => onChange(withProduct(row, e.target.value as QuoteProductKey))}
        >
          {QUOTE_PRODUCT_KEYS.map((key) => (
            <option key={key} value={key}>
              {PRICING_PRODUCT_LABELS[key]}
            </option>
          ))}
        </select>
      </div>

      {row.notes.trim() && (
        <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          <span className="font-semibold">ملاحظات العميل:</span> <span dir="auto" className="whitespace-pre-wrap">{row.notes}</span>
        </p>
      )}

      {row.mode !== "booklet" && (
        <div className="flex flex-col gap-1.5">
          <Segmented
            label="طريقة التسعير"
            value={row.mode}
            onChange={(mode) => set("mode", mode)}
            options={[
              { value: "flat", label: "حسب الورق" },
              { value: "fixed", label: "سعر ثابت" },
            ]}
          />
          <p className={cn("text-xs", row.mode === "flat" ? "font-semibold text-foreground" : "text-muted-foreground")}>
            حسب الورق: يحسب السعر من الخامة والطباعة والقص، ويدخل الربح عليه.
          </p>
          <p className={cn("text-xs", row.mode === "fixed" ? "font-semibold text-foreground" : "text-muted-foreground")}>
            سعر ثابت: تكتبون سعر الحبة بنفسكم، بدون حساب ولا ربح.
          </p>
        </div>
      )}

      {boxOrBag && (
        <div className="flex flex-col gap-1.5">
          <p className="text-xs font-semibold text-muted-foreground">
            المقاس النهائي ({row.product === "box" ? "علبة" : "كيس"}) بالسم
          </p>
          <div className="grid grid-cols-3 gap-3">
            {([0, 1, 2] as const).map((i) => (
              <Field key={i} label={dimLabels[i]}>
                <Input
                  dir="ltr"
                  inputMode="decimal"
                  value={row.dims[i]}
                  onChange={(e) => {
                    const dims: PriceRow["dims"] = [...row.dims];
                    dims[i] = e.target.value;
                    set("dims", dims);
                  }}
                />
              </Field>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {row.mode === "booklet" ? (
          <Field label="المقاس">
            <select className={selectClass} value={row.bookletSize} onChange={(e) => set("bookletSize", e.target.value === "A4" ? "A4" : "A5")}>
              <option value="A5">A5</option>
              <option value="A4">A4</option>
            </select>
          </Field>
        ) : boxOrBag ? null : (
          <Field label="المقاس (سم)">
            <Input dir="ltr" inputMode="text" value={row.size} onChange={(e) => set("size", e.target.value)} placeholder="10x10" />
          </Field>
        )}
        <Field label="الكمية">
          <Input dir="ltr" inputMode="numeric" value={row.qty} onChange={(e) => set("qty", e.target.value)} />
        </Field>

        {row.mode === "booklet" && (
          <Field label="عدد الصفحات">
            <Input dir="ltr" inputMode="numeric" value={row.pages} onChange={(e) => set("pages", e.target.value)} />
          </Field>
        )}

        {row.mode === "fixed" && (
          <Field label="سعر الحبة (KWD)">
            <Input dir="ltr" inputMode="decimal" value={row.unitPrice} onChange={(e) => set("unitPrice", e.target.value)} placeholder="0.000" />
          </Field>
        )}

        {row.mode === "flat" && (
          <Field label="الوجوه">
            <Segmented
              label="الوجوه"
              value={row.sides}
              onChange={(sides) => set("sides", sides)}
              options={[
                { value: 1, label: "وجه" },
                { value: 2, label: "وجهين" },
              ]}
            />
          </Field>
        )}

        {row.mode !== "fixed" && (
          <Field label={row.mode === "booklet" ? "ورق الداخل" : "الخامة"}>
            <select
              className={selectClass}
              value={row.material}
              onChange={(e) => set("material", e.target.value as PriceRow["material"])}
            >
              {row.material === "" && <option value="">اختاروا…</option>}
              {MATERIAL_KEYS.map((key) => (
                <option key={key} value={key}>
                  {MATERIAL_LABELS[key]}
                </option>
              ))}
            </select>
          </Field>
        )}

        {row.mode !== "fixed" && (
          <Field label={row.mode === "booklet" ? "لامنيشن الغلاف" : "لامنيشن"}>
            <select className={selectClass} value={row.lamSides} onChange={(e) => set("lamSides", Number(e.target.value) as PriceRow["lamSides"])}>
              <option value={0}>بدون</option>
              <option value={1}>وجه</option>
              <option value={2}>وجهين</option>
            </select>
          </Field>
        )}

        {row.mode === "flat" && !boxOrBag && (
          <Field label="القص">
            <select className={selectClass} value={row.cut} onChange={(e) => set("cut", e.target.value as CutMode)}>
              {(Object.keys(CUT_LABELS) as CutMode[]).map((key) => (
                <option key={key} value={key}>
                  {CUT_LABELS[key]}
                </option>
              ))}
            </select>
          </Field>
        )}

        {row.mode === "flat" && !boxOrBag && row.cut === "manual" && (
          <Field label="سعر القص (اختياري)">
            <Input dir="ltr" inputMode="decimal" value={row.cutCharge} onChange={(e) => set("cutCharge", e.target.value)} placeholder="تلقائي" />
          </Field>
        )}
      </div>

      {row.mode === "flat" && (
        <div className="flex flex-col gap-3">
          <button
            type="button"
            onClick={() => setAdvancedOpen((open) => !open)}
            aria-expanded={advancedShown}
            className="inline-flex min-h-10 items-center gap-1.5 self-start rounded-lg text-xs font-semibold text-secondary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronDown className={cn("size-4 transition-transform", advancedShown && "rotate-180")} aria-hidden />
            متقدم
          </button>
          {advancedShown && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {boxOrBag && (
                <Field label="المقاس المفرود (إذا عندك دايلاين جاهز)" className="col-span-2 sm:col-span-3">
                  <Input
                    dir="ltr"
                    inputMode="text"
                    value={row.flatOverride}
                    onChange={(e) => set("flatOverride", e.target.value)}
                    placeholder="مثال: 42x31"
                  />
                </Field>
              )}
              <Field label="الفرخ">
                <select className={selectClass} value={row.forceSheet} onChange={(e) => set("forceSheet", e.target.value as PriceRow["forceSheet"])}>
                  <option value="">تلقائي (الأرخص)</option>
                  {SHEET_NAMES.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="عدد القطع في الفرخ">
                <Input dir="ltr" inputMode="numeric" value={row.forceUps} onChange={(e) => set("forceUps", e.target.value)} placeholder="تلقائي" />
              </Field>
            </div>
          )}
        </div>
      )}

      {boxOrBag && flat && item && item.internal.sheet && item.internal.ups !== undefined && (
        <p className="rounded-xl bg-muted/50 px-3 py-2 text-sm text-muted-foreground">
          المقاس المفرود <span dir="ltr" className="font-bold tabular-nums text-foreground">{flatSizeText(flat)}</span> سم — يدخل{" "}
          <span dir="ltr" className="font-bold tabular-nums text-foreground">{item.internal.ups}</span> قطعة في الفرخ{" "}
          <span dir="ltr" className="font-bold text-foreground">{item.internal.sheet}</span>
          {row.forceUps.trim() !== "" ? " (يدوي)" : row.forceSheet === "" ? " (الأرخص)" : ""}
          {item.internal.sheets !== undefined && (
            <>
              {" "}— <span dir="ltr" className="font-bold tabular-nums text-foreground">{item.internal.sheets}</span> فرخ
            </>
          )}
        </p>
      )}

      {error && (
        <p role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {error}
        </p>
      )}
    </li>
  );
}

function OptionCard({
  option,
  selected,
  onSelect,
  title,
}: {
  option: QuoteOption;
  selected: boolean;
  onSelect: () => void;
  title: string;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        "flex min-h-28 flex-col gap-2 rounded-2xl border-2 p-4 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        selected ? "border-secondary bg-secondary/10" : "border-border bg-card hover:bg-muted/40"
      )}
    >
      <span className="text-xs font-bold text-muted-foreground">{title}</span>
      <span dir="ltr" className="text-start text-3xl font-bold tabular-nums text-foreground">
        {kwd(option.total)} <span className="text-sm font-semibold text-muted-foreground">KWD</span>
      </span>
      <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
        {option.lines.map((line, i) => (
          <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span dir="auto" className="min-w-0 truncate">{line.label}</span>
            <span dir="ltr" className="tabular-nums">
              {line.qty} × {kwd(line.unit)}
            </span>
          </li>
        ))}
      </ul>
    </button>
  );
}

export function PriceThisSheet({
  request,
  open,
  onOpenChange,
  onQuoted,
  onChanged,
}: {
  request: QuoteRequestListItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after WhatsApp — the parent marks the request Quoted. */
  onQuoted: () => void;
  /** Called after the price is approved or the estimate is made — the parent refetches the request. */
  onChanged: () => void;
}) {
  const [rows, setRows] = useState<PriceRow[]>(() => request.items.map((item, i) => buildRow(item, `${request.id}-${i}`)));
  const [markup, setMarkup] = useState("");
  const [choice, setChoice] = useState<"A" | "B">("A");
  const [showInternal, setShowInternal] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [estimateError, setEstimateError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  // The estimate lives on the request itself (so it survives closing the sheet and reloads); this only
  // covers the moment between creating it and the list refetching.
  const [justMade, setJustMade] = useState<{ docNumber: string | null; url: string } | null>(null);
  const estimate = request.estimate ?? justMade;

  const quote = useMemo(() => priceQuote(rows, markup), [rows, markup]);
  const options = quote.options;
  const selected = options ? (choice === "A" ? options[0] : options[1]) : null;
  const message = selected
    ? buildCustomerMessage(
        { requestNumber: request.requestNumber, customerName: request.customerName, fulfillmentType: request.fulfillmentType },
        rows,
        selected
      )
    : null;

  const updateRow = (index: number, row: PriceRow) => setRows((prev) => prev.map((r, i) => (i === index ? row : r)));

  const copyMessage = async () => {
    if (!message) return;
    try {
      await navigator.clipboard.writeText(message);
      toast.success("تم نسخ الرسالة — الصقوها للعميل");
    } catch {
      toast.error("ما قدرت أنسخ — جربوا واتساب");
    }
  };

  const markQuoted = () => {
    if (request.status === "new") onQuoted();
  };

  const approveCurrent = async (): Promise<boolean> => {
    if (!selected) return false;
    const result = await approveQuotePrice({
      requestId: request.id,
      quote: { option: choice, total: selected.total, lines: buildEstimateLines(rows, selected) },
    });
    if (!result.ok) {
      toast.error(result.message);
      return false;
    }
    onChanged();
    return true;
  };

  const approvePrice = async () => {
    setApproving(true);
    try {
      if (await approveCurrent()) toast.success("تم اعتماد السعر — الحين تقدرون تنشئون عرض السعر في QuickBooks من الكرت");
    } finally {
      setApproving(false);
    }
  };

  const createEstimate = async () => {
    if (!selected) return;
    setCreating(true);
    setEstimateError(null);
    try {
      // The estimate is made from the saved, approved price — so approve this one first.
      if (!(await approveCurrent())) {
        setConfirmOpen(false);
        return;
      }
      const result = await createQuoteEstimate({ requestId: request.id });
      if (!result.ok) {
        setEstimateError(result.message);
        return;
      }
      setJustMade({ docNumber: result.docNumber, url: result.url });
      setConfirmOpen(false);
      toast.success(`تم إنشاء عرض السعر في QuickBooks${result.docNumber ? ` #${result.docNumber}` : ""}`);
      onChanged();
    } catch (error) {
      setEstimateError(error instanceof Error ? error.message : "تعذّر إنشاء عرض السعر");
    } finally {
      setCreating(false);
    }
  };

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          dir="rtl"
          showCloseButton={false}
          className="mx-auto h-[92dvh] max-h-[92dvh] rounded-t-3xl sm:max-w-3xl"
          aria-describedby="price-this-description"
        >
          <SheetHeader className="relative pr-6 pl-14">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label="إغلاق"
              className="absolute top-4 left-4 flex size-10 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="size-5" aria-hidden />
            </button>
            <SheetTitle dir="auto" className="text-start">
              <span dir="ltr" className="font-mono">{request.requestNumber}</span> — {request.customerName}
            </SheetTitle>
            <SheetDescription id="price-this-description">سعّروا كل بند، واختاروا الخيار، وبعدها انسخوا الرسالة أو أرسلوها.</SheetDescription>
          </SheetHeader>

          <SheetBody className="flex flex-col gap-5">
            {request.approvedQuote && (
              <p className="flex items-center gap-2 rounded-2xl bg-success/10 px-4 py-3 text-sm font-medium">
                <Check className="size-4 shrink-0 text-success" aria-hidden />
                <span>
                  السعر المعتمد: خيار {request.approvedQuote.option} —{" "}
                  <span dir="ltr" className="font-bold tabular-nums">{kwd(request.approvedQuote.total)} KWD</span>
                  {request.estimate ? " · عرض السعر موجود في QuickBooks" : " · اعتمدوا من جديد لو تغيّر السعر"}
                </span>
              </p>
            )}
            <ul className="flex flex-col gap-4">
              {rows.map((row, index) => {
                const result = quote.rows[index];
                return (
                  <RowEditor
                    key={row.id}
                    row={row}
                    index={index}
                    total={rows.length}
                    error={result && !result.ok ? result.error : null}
                    item={result && result.ok ? result.item : null}
                    onChange={(next) => updateRow(index, next)}
                  />
                );
              })}
            </ul>

            <div className="flex flex-col gap-1.5">
              <Field label="نسبة الربح % (اختياري، لكل العرض)">
                <Input dir="ltr" inputMode="decimal" value={markup} onChange={(e) => setMarkup(e.target.value)} placeholder="تلقائي" />
              </Field>
              <p className="text-xs text-muted-foreground">{MARKUP_HELP}</p>
            </div>

            {options ? (
              <>
                <div role="radiogroup" aria-label="اختيار العرض" className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <OptionCard option={options[0]} title="الخيار A" selected={choice === "A"} onSelect={() => setChoice("A")} />
                  <OptionCard option={options[1]} title="الخيار B" selected={choice === "B"} onSelect={() => setChoice("B")} />
                </div>

                <section className="rounded-2xl border border-dashed border-border">
                  <button
                    type="button"
                    onClick={() => setShowInternal((v) => !v)}
                    aria-expanded={showInternal}
                    className="flex min-h-12 w-full items-center justify-between gap-2 px-4 text-sm font-semibold text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span>داخلي — لا يُرسل للعميل</span>
                    <ChevronDown className={cn("size-4 transition-transform", showInternal && "rotate-180")} aria-hidden />
                  </button>
                  {showInternal && (
                    <ul className="flex flex-col gap-3 border-t border-dashed border-border p-4">
                      {quote.items.map((item, i) => (
                        <li key={i} className="text-sm">
                          <p dir="auto" className="font-bold">{item.label}</p>
                          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-muted-foreground">
                            <dt>التكلفة</dt>
                            <dd dir="ltr" className="text-start font-medium tabular-nums text-foreground">{kwd(item.internal.cost)}</dd>
                            {item.internal.sheet && (
                              <>
                                <dt>الفرخ</dt>
                                <dd dir="ltr" className="text-start font-medium text-foreground">{item.internal.sheet}</dd>
                              </>
                            )}
                            {item.internal.ups !== undefined && (
                              <>
                                <dt>القطع في الفرخ</dt>
                                <dd dir="ltr" className="text-start font-medium tabular-nums text-foreground">{item.internal.ups}</dd>
                              </>
                            )}
                            {item.internal.sheets !== undefined && (
                              <>
                                <dt>عدد الورق</dt>
                                <dd dir="ltr" className="text-start font-medium tabular-nums text-foreground">{item.internal.sheets}</dd>
                              </>
                            )}
                            <dt>الربح A / B</dt>
                            <dd dir="ltr" className="text-start font-medium tabular-nums text-foreground">
                              {item.options[0].markupPct}% / {item.options[1].markupPct}%
                            </dd>
                          </dl>
                          {item.internal.notes.length > 0 && (
                            <ul dir="ltr" className="mt-1 list-disc ps-5 text-xs text-muted-foreground">
                              {item.internal.notes.map((note, n) => (
                                <li key={n}>{note}</li>
                              ))}
                            </ul>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </>
            ) : (
              <p className="rounded-2xl bg-muted/40 px-4 py-6 text-center text-sm text-muted-foreground">
                أكملوا بيانات كل البنود (المقاس، الخامة، الكمية…) ويطلع السعر هنا.
              </p>
            )}
          </SheetBody>

          <SheetFooter className="flex-wrap justify-stretch gap-2 pb-safe">
            <Button type="button" variant="outline" className="min-h-12 flex-1" disabled={!message} onClick={copyMessage}>
              <Copy /> نسخ الرسالة
            </Button>
            {message ? (
              <Button asChild variant="success" className="min-h-12 flex-1">
                <a
                  href={whatsappLinkWithText(request.customerMobile, message)}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={markQuoted}
                >
                  <MessageCircle /> واتساب
                </a>
              </Button>
            ) : (
              <Button type="button" variant="success" className="min-h-12 flex-1" disabled>
                <MessageCircle /> واتساب
              </Button>
            )}
            {!estimate && (
              <Button type="button" variant="outline" className="min-h-12 flex-1" disabled={!selected || approving} onClick={approvePrice}>
                {approving ? <Loader2 className="animate-spin" /> : <Check />} اعتماد السعر
              </Button>
            )}
            {estimate ? (
              <Button asChild variant="outline" className="min-h-12 flex-1">
                <a href={estimate.url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink /> عرض السعر{estimate.docNumber ? ` #${estimate.docNumber}` : ""}
                </a>
              </Button>
            ) : (
              <Button
                type="button"
                variant="primary"
                className="min-h-12 flex-1"
                disabled={!selected}
                onClick={() => {
                  setEstimateError(null);
                  setConfirmOpen(true);
                }}
              >
                <FileText /> عرض سعر QuickBooks
              </Button>
            )}
          </SheetFooter>
        </SheetContent>
      </Sheet>

      <Dialog open={confirmOpen} onOpenChange={(next) => !creating && setConfirmOpen(next)}>
        <DialogContent dir="rtl" className="max-w-sm" showCloseButton={false}>
          <DialogHeader className="text-start">
            <DialogTitle>إنشاء عرض سعر في QuickBooks؟</DialogTitle>
            <DialogDescription>
              عرض سعر (Estimate) وليس فاتورة، ولا يُرسل للعميل من QuickBooks.
            </DialogDescription>
          </DialogHeader>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-xl bg-muted/40 p-3 text-sm">
            <dt className="text-muted-foreground">العميل</dt>
            <dd dir="auto" className="font-semibold">{request.customerName}</dd>
            <dt className="text-muted-foreground">الخيار</dt>
            <dd className="font-semibold">{choice}</dd>
            <dt className="text-muted-foreground">الإجمالي</dt>
            <dd dir="ltr" className="text-start font-bold tabular-nums">{selected ? kwd(selected.total) : "—"} KWD</dd>
          </dl>
          {estimateError && (
            <p role="alert" className="flex items-start gap-2 rounded-xl bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span dir="auto">{estimateError}</span>
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-11" disabled={creating} onClick={() => setConfirmOpen(false)}>
              إلغاء
            </Button>
            <Button type="button" variant="primary" className="min-h-11" disabled={creating || !selected} onClick={createEstimate}>
              {creating && <Loader2 className="animate-spin" />} إنشاء
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
