import { formatTypeLabel } from "@shared/trailer-format";
import { useState, useRef, useEffect, useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { loginPath } from "@/lib/login-path";
import { Panel } from "@/components/brand";
import { PageShell } from "@/components/brand/page-shell";
import { AdminPage, AuditList } from "@/components/admin/kit";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { queryClient, apiRequest } from "@/lib/queryClient";
import { Plus, Trash2, Upload, Star, Loader2, ImageOff, QrCode, Link as LinkIcon } from "lucide-react";
import type { TrailerWithPhotos } from "@shared/schema";

// ── Types ──────────────────────────────────────────────────────────────────
interface AuditLogEntry {
  id: string;
  actorName?: string;
  actionType: string;
  description: string;
  isAdminEntry: boolean;
  createdAt: string;
}

interface PhotoState {
  id?: string;
  url: string;
  isPrimary: boolean;
  displayOrder: number;
  uploading?: boolean;
  local?: boolean;
}

interface TrailerFormData {
  vin: string;
  type: string;
  make: string;
  model: string;
  year: string;
  priceMonthly: string;
  engineHourRate: string;
  status: string;
  description: string;
  location: string;
}

const DEFAULT_FORM: TrailerFormData = {
  vin: "", type: "dry_van", make: "", model: "", year: "",
  priceMonthly: "", engineHourRate: "", status: "available", description: "", location: "",
};

const TRAILER_TYPES = ["dry_van", "reefer", "flatbed", "chassis", "specialized"].map((value) => ({ value, label: formatTypeLabel(value) }));

const STATUSES = [
  { value: "available", label: "Available" },
  { value: "maintenance", label: "Maintenance" },
  { value: "inactive", label: "Inactive" },
];

// ── Main Component ─────────────────────────────────────────────────────────
export default function TrailerForm() {
  const { id } = useParams<{ id?: string }>();
  const isEdit = !!id && id !== "new";
  const { user, isLoading: authLoading } = useAuth();
  const [, navigate] = useLocation();
  const { toast } = useToast();

  const [form, setForm] = useState<TrailerFormData>(DEFAULT_FORM);
  const [features, setFeatures] = useState<string[]>([]);
  const [newFeature, setNewFeature] = useState("");
  const [photos, setPhotos] = useState<PhotoState[]>([]);
  const [urlInput, setUrlInput] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Load all admin trailers, then find the one we want to edit
  const { data: allTrailers, isLoading: loadingTrailers } = useQuery<TrailerWithPhotos[]>({
    queryKey: ["/api/admin/trailers"],
    queryFn: async () => {
      const res = await fetch("/api/admin/trailers", { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load trailers");
      return res.json();
    },
    enabled: isEdit && !!user && user.role === "admin",
  });

  const trailerData = isEdit ? allTrailers?.find(t => t.id === id) : undefined;

  // Audit trail (edit mode only)
  const { data: auditLogs } = useQuery<AuditLogEntry[]>({
    queryKey: ["/api/admin/audit", "trailer", id],
    queryFn: async () => {
      const res = await fetch(`/api/admin/audit/trailer/${id}`, { credentials: "include" });
      if (!res.ok) throw new Error("Failed to load audit log");
      return res.json();
    },
    enabled: isEdit && !!user && user.role === "admin",
  });

  // Initialize form state once trailer data is available
  useEffect(() => {
    if (trailerData && !initialized) {
      setForm({
        vin: trailerData.vin ?? "",
        type: trailerData.type ?? "dry_van",
        make: trailerData.make ?? "",
        model: trailerData.model ?? "",
        year: trailerData.year ?? "",
        priceMonthly: trailerData.priceMonthly ? String(trailerData.priceMonthly / 100) : "",
        engineHourRate: trailerData.engineHourRate ? String(trailerData.engineHourRate / 100) : "",
        status: trailerData.status ?? "available",
        description: trailerData.description ?? "",
        location: trailerData.location ?? "",
      });
      try {
        setFeatures(trailerData.features ? JSON.parse(trailerData.features) : []);
      } catch {
        setFeatures([]);
      }
      setPhotos(
        [...trailerData.photos]
          .sort((a, b) => {
            if (a.isPrimary) return -1;
            if (b.isPrimary) return 1;
            return a.displayOrder - b.displayOrder;
          })
          .map((p) => ({
            id: p.id,
            url: p.url,
            isPrimary: p.isPrimary,
            displayOrder: p.displayOrder,
          }))
      );
      setInitialized(true);
    }
  }, [trailerData, initialized]);

  // ── Photo upload via file ────────────────────────────────────────────────
  const uploadFile = useCallback(async (file: File, slotOrder: number) => {
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/admin/upload", { method: "POST", body: fd, credentials: "include" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ message: "Upload failed" }));
        throw new Error((body as { message?: string }).message ?? "Upload failed");
      }
      const { url } = await res.json() as { url: string };
      setPhotos(prev => {
        const next = [...prev];
        const idx = next.findIndex(p => p.uploading && p.displayOrder === slotOrder);
        if (idx !== -1) next[idx] = { ...next[idx], url, uploading: false };
        return next;
      });
    } catch (err: unknown) {
      setPhotos(prev => prev.filter(p => !(p.uploading && p.displayOrder === slotOrder)));
      toast({
        title: "Upload failed",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    }
  }, [toast]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    setPhotos(prev => {
      const baseOrder = prev.length;
      const newSlots: PhotoState[] = files.map((_, i) => ({
        url: "",
        isPrimary: prev.length === 0 && i === 0,
        displayOrder: baseOrder + i,
        uploading: true,
        local: true,
      }));
      // Kick off uploads
      files.forEach((f, i) => uploadFile(f, baseOrder + i));
      return [...prev, ...newSlots];
    });
    e.target.value = "";
  };

  const addPhotoByUrl = () => {
    const trimmed = urlInput.trim();
    if (!trimmed) return;
    try { new URL(trimmed); } catch { toast({ title: "Invalid URL", variant: "destructive" }); return; }
    setPhotos(prev => [
      ...prev,
      { url: trimmed, isPrimary: prev.length === 0, displayOrder: prev.length, local: true }
    ]);
    setUrlInput("");
  };

  const removePhoto = async (idx: number) => {
    const photo = photos[idx];
    if (photo.id && isEdit) {
      try {
        await apiRequest("DELETE", `/api/admin/photos/${photo.id}`);
        queryClient.invalidateQueries({ queryKey: ["/api/admin/trailers"] });
      } catch {
        toast({ title: "Error", description: "Failed to delete photo.", variant: "destructive" });
        return;
      }
    }
    setPhotos(prev => {
      const next = prev.filter((_, i) => i !== idx).map((p, i) => ({ ...p, displayOrder: i }));
      if (next.length > 0 && !next.some(p => p.isPrimary)) next[0].isPrimary = true;
      return next;
    });
  };

  const setPrimary = (idx: number) => {
    setPhotos(prev => prev.map((p, i) => ({ ...p, isPrimary: i === idx })));
  };

  // ── Form submit ──────────────────────────────────────────────────────────
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.vin.trim()) { toast({ title: "VIN is required", variant: "destructive" }); return; }
    if (!form.priceMonthly || isNaN(parseFloat(form.priceMonthly))) {
      toast({ title: "Valid monthly price is required", variant: "destructive" }); return;
    }

    setSubmitting(true);
    try {
      const payload = {
        vin: form.vin.trim().toUpperCase(),
        type: form.type,
        make: form.make.trim() || null,
        model: form.model.trim() || null,
        year: form.year.trim() || null,
        priceMonthly: Math.round(parseFloat(form.priceMonthly) * 100),
        engineHourRate: form.engineHourRate ? Math.round(parseFloat(form.engineHourRate) * 100) : null,
        status: form.status,
        description: form.description.trim() || null,
        location: form.location.trim() || null,
        features: features.length > 0 ? JSON.stringify(features) : null,
      };

      let trailerId: string;

      if (isEdit) {
        await apiRequest("PATCH", `/api/admin/trailers/${id}`, payload);
        trailerId = id!;
      } else {
        const res = await apiRequest("POST", `/api/admin/trailers`, payload);
        const created = await res.json() as { id: string };
        trailerId = created.id;
      }

      // Sync new (local, unsaved) photos
      const unsavedPhotos = photos.filter(p => !p.id && p.url && !p.uploading);
      for (const p of unsavedPhotos) {
        await apiRequest("POST", `/api/admin/trailers/${trailerId}/photos`, {
          url: p.url,
          isPrimary: p.isPrimary,
          displayOrder: p.displayOrder,
        });
      }

      // Persist primary/order changes for already-saved photos
      const savedPhotos = photos.filter(p => !!p.id);
      for (const p of savedPhotos) {
        await apiRequest("PATCH", `/api/admin/photos/${p.id}`, {
          isPrimary: p.isPrimary,
          displayOrder: p.displayOrder,
        });
      }

      queryClient.invalidateQueries({ queryKey: ["/api/admin/trailers"] });
      queryClient.invalidateQueries({ queryKey: ["/api/trailers"] });

      toast({ title: isEdit ? "Trailer updated" : "Trailer created", description: "Changes saved." });
      navigate("/admin/inventory");
    } catch (err: unknown) {
      toast({
        title: "Error",
        description: err instanceof Error ? err.message : "Something went wrong",
        variant: "destructive",
      });
    } finally {
      setSubmitting(false);
    }
  };

  // ── Guards ─────────────────────────────────────────────────────────────
  if (authLoading) {
    return <div className="min-h-screen bg-background flex items-center justify-center"><Skeleton className="h-8 w-48" /></div>;
  }
  if (!user || user.role !== "admin") { navigate(loginPath()); return null; }
  if (isEdit && loadingTrailers && !initialized) {
    return (
      <PageShell width="medium" footer={false} className="space-y-4">
        {[1,2,3,4].map(i => <Skeleton key={i} className="h-20 w-full" />)}
      </PageShell>
    );
  }

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <AdminPage
      title={isEdit ? "Edit Trailer" : "Add New Trailer"}
      back={{ href: "/admin/inventory", label: "Inventory" }}
      width="medium"
      actions={isEdit && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            const a = document.createElement("a");
            a.href = `/api/admin/trailers/${id}/qr`;
            a.download = `trailer-${form.vin || id}-qr.png`;
            a.click();
          }}
        >
          <QrCode /> Download QR
        </Button>
      )}
    >
        <form onSubmit={handleSubmit} className="space-y-5">
          {/* ── Basic Info ─────────────────────────────────────────────── */}
          <Panel title="Basic Info">
            <div className="space-y-4">

            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="vin">VIN *</Label>
                <Input
                  id="vin"
                  value={form.vin}
                  onChange={e => setForm(f => ({ ...f, vin: e.target.value }))}
                  placeholder="1XPBDP9X0ND123456"
                 
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="type">Type *</Label>
                <Select value={form.type} onValueChange={v => setForm(f => ({ ...f, type: v }))}>
                  <SelectTrigger id="type"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {TRAILER_TYPES.map(t => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="make">Make</Label>
                <Input
                  id="make"
                  value={form.make}
                  onChange={e => setForm(f => ({ ...f, make: e.target.value }))}
                  placeholder="Utility, Wabash, Great Dane…"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="model">Model</Label>
                <Input
                  id="model"
                  value={form.model}
                  onChange={e => setForm(f => ({ ...f, model: e.target.value }))}
                  placeholder="3000R, Duraplate…"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="year">Year</Label>
                <Input
                  id="year"
                  value={form.year}
                  onChange={e => setForm(f => ({ ...f, year: e.target.value }))}
                  placeholder="2022"
                  maxLength={4}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="status">Status</Label>
                <Select value={form.status} onValueChange={v => setForm(f => ({ ...f, status: v }))}>
                  <SelectTrigger id="status"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {STATUSES.map(s => <SelectItem key={s.value} value={s.value}>{s.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            </div>
            </div>
          </Panel>

          {/* ── Pricing ────────────────────────────────────────────────── */}
          <Panel title="Pricing">
            <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="priceMonthly">Monthly Rate (USD) *</Label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">$</span>
                  <Input
                    id="priceMonthly"
                    value={form.priceMonthly}
                    onChange={e => setForm(f => ({ ...f, priceMonthly: e.target.value }))}
                    placeholder="2500"
                    className="pl-6"
                    required
                    type="number"
                    min="0"
                    step="0.01"
                  />
                </div>
              </div>
              {form.type === "reefer" && (
                <div className="space-y-1.5">
                  <Label htmlFor="engineHourRate">Engine Hour Rate (USD, optional)</Label>
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-sm">$</span>
                    <Input
                      id="engineHourRate"
                      value={form.engineHourRate}
                      onChange={e => setForm(f => ({ ...f, engineHourRate: e.target.value }))}
                      placeholder="leave blank"
                      className="pl-6"
                      type="number"
                      min="0"
                      step="0.01"
                    />
                  </div>
                  <p className="text-[0.8125rem] text-muted-foreground">Leave blank: reefer engine hours are included in the monthly rate. A value here puts this unit on per-hour billing and shows the rate on its listing.</p>
                </div>
              )}
            </div>
            </div>
          </Panel>

          {/* ── Description & Features ─────────────────────────────────── */}
          <Panel title="Description & Features">
            <div className="space-y-4">

            <div className="space-y-1.5">
              <Label htmlFor="location">Yard / Location</Label>
              <Input
                id="location"
                value={form.location}
                onChange={e => setForm(f => ({ ...f, location: e.target.value }))}
                placeholder="e.g. Inwood, WV"
              />
              <p className="text-[0.8125rem] text-muted-foreground">The yard or city where this trailer is based.</p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="description">Description</Label>
              <Textarea
                id="description"
                value={form.description}
                onChange={e => setForm(f => ({ ...f, description: e.target.value }))}
                placeholder="One or two factual lines: length, reefer unit, floor, doors, build date…"
                rows={4}
              />
              <p className="text-[0.8125rem] text-muted-foreground">
                Shown under the headline on the public card. Keep it to specs a renter can verify; skip condition
                adjectives ("clean", "good condition"), branding notes, plate numbers and anything the headline or
                status already says.
              </p>
            </div>

            <div className="space-y-2">
              <Label>Features</Label>
              <p className="text-[0.8125rem] text-muted-foreground">
                One spec per entry, e.g. "53 ft", "Thermo King reefer unit", "Aluminum T-floor", "Roll-up rear door".
              </p>
              <div className="flex gap-2">
                <Input
                  value={newFeature}
                  onChange={e => setNewFeature(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      const v = newFeature.trim();
                      if (v && !features.includes(v)) setFeatures(f => [...f, v]);
                      setNewFeature("");
                    }
                  }}
                  placeholder="e.g. 53 ft"
                />
                <Button
                  type="button"
                  variant="outline"
                  className="shrink-0"
                  onClick={() => {
                    const v = newFeature.trim();
                    if (v && !features.includes(v)) setFeatures(f => [...f, v]);
                    setNewFeature("");
                  }}
                >
                  <Plus className="w-4 h-4" />
                  Add
                </Button>
              </div>
              {features.length > 0 && (
                <ul className="mt-2 space-y-1.5">
                  {features.map((feat, i) => (
                    <li key={i} className="flex items-center justify-between border border-border bg-background pl-3 text-sm">
                      <span>{feat}</span>
                      <button
                        type="button"
                        onClick={() => setFeatures(f => f.filter((_, fi) => fi !== i))}
                        className="grid h-11 w-11 shrink-0 place-items-center text-destructive hover:bg-danger-soft"
                        aria-label="Remove feature"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            </div>
          </Panel>

          {/* ── Photos ─────────────────────────────────────────────────── */}
          <Panel title="Photos">
            <div className="space-y-4">
            <p className="text-[0.8125rem] text-muted-foreground">
              Upload files (requires Cloudinary) or paste image URLs. Use the star under a photo to make it the primary one, or the bin to remove it.
            </p>

            {/* Upload + URL row */}
            <div className="flex flex-wrap gap-3">
              <input
                type="file"
                ref={fileRef}
                multiple
                accept="image/*"
                className="hidden"
                onChange={handleFileChange}
              />
              <Button
                type="button"
                variant="outline"
                onClick={() => fileRef.current?.click()}
              >
                <Upload className="w-4 h-4" />
                Upload File
              </Button>

              <div className="flex flex-1 min-w-[200px] gap-2">
                <Input
                  value={urlInput}
                  onChange={e => setUrlInput(e.target.value)}
                  onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addPhotoByUrl(); }}}
                  placeholder="Or paste image URL…"
                  className="flex-1"
                />
                <Button type="button" variant="outline" className="shrink-0" onClick={addPhotoByUrl}>
                  <LinkIcon className="w-4 h-4" />
                  Add
                </Button>
              </div>
            </div>

            {/* Photo grid */}
            {photos.length > 0 ? (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {photos.map((photo, idx) => (
                  <div
                    key={idx}
                    className={`border-maroon bg-card ${photo.isPrimary ? "border-4" : "border-2"}`}
                  >
                    <div className="relative aspect-video">
                    {photo.uploading ? (
                      <div className="w-full h-full bg-muted flex items-center justify-center">
                        <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
                      </div>
                    ) : photo.url ? (
                      <img src={photo.url} alt={`Photo ${idx + 1}`} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full bg-muted flex items-center justify-center">
                        <ImageOff className="w-6 h-6 text-muted-foreground" />
                      </div>
                    )}

                    {photo.isPrimary && (
                      <span className="lettering absolute left-0 top-0 bg-maroon px-2 py-1 text-base text-cream">Primary</span>
                    )}
                    </div>

                    {/* Controls: always in view, so they work without a mouse */}
                    <div className="flex justify-between border-t border-border">
                      <button
                        type="button"
                        onClick={() => setPrimary(idx)}
                        className="grid h-11 w-11 place-items-center text-primary hover:bg-accent"
                        title={photo.isPrimary ? "Primary photo" : "Set as primary"}
                        aria-label={photo.isPrimary ? "Primary photo" : "Set as primary"}
                      >
                        <Star className={`h-5 w-5 ${photo.isPrimary ? "fill-current" : ""}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => removePhoto(idx)}
                        className="grid h-11 w-11 place-items-center text-destructive hover:bg-danger-soft"
                        title="Remove photo"
                        aria-label="Remove photo"
                      >
                        <Trash2 className="h-5 w-5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div
                className="flex cursor-pointer flex-col items-center gap-2 border-2 border-dashed border-input px-4 py-10 text-center hover:bg-secondary"
                onClick={() => fileRef.current?.click()}
              >
                <Upload className="h-7 w-7 text-primary" />
                <p className="text-sm">Click to upload or paste a URL above</p>
                <p className="text-[0.8125rem] text-muted-foreground">PNG, JPG, WebP up to 10 MB</p>
              </div>
            )}
            </div>
          </Panel>

          {/* ── Submit ────────────────────────────────────────────────── */}
          <div className="flex flex-wrap items-center gap-2 max-sm:sticky max-sm:bottom-0 max-sm:z-10 max-sm:-mx-5 max-sm:border-t-2 max-sm:border-maroon max-sm:bg-background max-sm:px-5 max-sm:py-2">
            <Button
              type="submit"
              className="max-sm:flex-1"
              size="lg"
              disabled={submitting || photos.some(p => p.uploading)}
            >
              {submitting && <Loader2 className="animate-spin" />}
              {isEdit ? "Save Changes" : "Create Trailer"}
            </Button>
            <Button asChild variant="ghost" size="lg"><Link href="/admin/inventory">Cancel</Link></Button>
          </div>

          {/* ── Audit Trail (edit mode only) ───────────────────────────── */}
          {isEdit && (
            <Panel title="Trailer Audit Trail" as="h3" action={<span className="text-sm text-muted-foreground">{auditLogs?.length ?? 0} entries</span>}>
              {!auditLogs ? (
                <div className="space-y-2">
                  {[1, 2, 3].map(i => <Skeleton key={i} className="h-4 w-full" />)}
                </div>
              ) : auditLogs.length === 0 ? (
                <p className="text-sm text-muted-foreground">No audit events recorded for this trailer yet.</p>
              ) : (
                <AuditList
                  entries={auditLogs.map(log => ({
                    id: log.id,
                    date: `${new Date(log.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "2-digit" })} ${new Date(log.createdAt).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" })}`,
                    text: (
                      <>
                        <strong>{log.actionType.replace(/_/g, " ")}</strong>: {log.description}
                        {log.actorName && <span className="text-muted-foreground"> ({log.actorName})</span>}
                      </>
                    ),
                  }))}
                />
              )}
            </Panel>
          )}
        </form>
    </AdminPage>
  );
}
