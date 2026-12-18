-- 18 Des 2026 — Kunci tarif bahan pembantu saat selesai jahit.
-- Masalah: jatah pembantu dihitung ulang dari hpp_item SAAT INI (v_pembantu_tarif_produk), padahal tarif
-- di Google Sheet sering berubah → penghematan, saldo, laba bulan lalu & laporan PO selesai ikut bergeser.
-- Solusi: setiap scan jahit/selesai menyimpan tarif komponen pembantu yang berlaku saat itu.
--   pembantu_kunci_scan   = penanda "scan ini sudah dikunci" (produk punya HPP saat scan)
--   pembantu_tarif_kunci  = tarif per komponen HPP × jenis saldo pada scan itu
-- Scan tanpa penanda (produk belum punya HPP saat scan) tetap memakai tarif HPP sekarang.
-- Scan dihapus (batal jahit) → kunci ikut terhapus (CASCADE). Koreksi qty → qty dibaca dari scan_log, tarif tetap.
-- Scan lama di-backfill dengan tarif HPP hari ini (riwayat tarif lama tidak tersimpan) → angka tidak berubah.

-- ── Tarif pembantu per komponen (aturan model menimpa default) ──
CREATE OR REPLACE VIEW public.v_pembantu_tarif_komponen WITH (security_invoker = on) AS
SELECT hi.tenant_id, hi.produk_id, hi.komponen_id,
       CASE WHEN am.id IS NOT NULL THEN am.jenis_id ELSE ad.jenis_id END AS jenis_id,
       hi.qty, hi.harga_satuan, hi.qty * hi.harga_satuan AS tarif
FROM hpp_item hi
JOIN produk p ON p.id = hi.produk_id
LEFT JOIN pembantu_aturan am ON am.komponen_id = hi.komponen_id AND am.model_id = p.model_id AND am.tenant_id = hi.tenant_id
LEFT JOIN pembantu_aturan ad ON ad.komponen_id = hi.komponen_id AND ad.model_id IS NULL AND ad.tenant_id = hi.tenant_id
WHERE (am.id IS NOT NULL OR ad.id IS NOT NULL)
  AND CASE WHEN am.id IS NOT NULL THEN am.jenis_id ELSE ad.jenis_id END IS NOT NULL;

-- ── Tabel kunci ──
CREATE TABLE IF NOT EXISTS public.pembantu_kunci_scan (
  scan_log_id uuid PRIMARY KEY REFERENCES public.scan_log(id) ON DELETE CASCADE,
  tenant_id   text NOT NULL,
  dikunci_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.pembantu_tarif_kunci (
  scan_log_id  uuid NOT NULL REFERENCES public.pembantu_kunci_scan(scan_log_id) ON DELETE CASCADE,
  komponen_id  uuid NOT NULL,
  jenis_id     uuid NOT NULL,
  qty          numeric NOT NULL,
  harga_satuan numeric NOT NULL,
  tarif        numeric NOT NULL,
  tenant_id    text NOT NULL,
  PRIMARY KEY (scan_log_id, komponen_id)
);
CREATE INDEX IF NOT EXISTS pembantu_tarif_kunci_jenis_idx ON public.pembantu_tarif_kunci (jenis_id);

ALTER TABLE public.pembantu_kunci_scan  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pembantu_tarif_kunci ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pembantu_kunci_scan_tenant_isolation ON public.pembantu_kunci_scan;
CREATE POLICY pembantu_kunci_scan_tenant_isolation ON public.pembantu_kunci_scan
  FOR SELECT USING (tenant_id = 'STX-001'::text);
DROP POLICY IF EXISTS pembantu_tarif_kunci_tenant_isolation ON public.pembantu_tarif_kunci;
CREATE POLICY pembantu_tarif_kunci_tenant_isolation ON public.pembantu_tarif_kunci
  FOR SELECT USING (tenant_id = 'STX-001'::text);

-- ── Kunci satu scan (idempoten) ──
CREATE OR REPLACE FUNCTION public._kunci_tarif_pembantu(p_scan_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_produk uuid; v_tenant text;
BEGIN
  SELECT pi.produk_id, sl.tenant_id INTO v_produk, v_tenant
  FROM scan_log sl JOIN bundle b ON b.id = sl.bundle_id JOIN po_item pi ON pi.id = b.po_item_id
  WHERE sl.id = p_scan_id AND sl.tahap = 'jahit' AND sl.tipe = 'selesai';
  IF v_produk IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM pembantu_kunci_scan WHERE scan_log_id = p_scan_id) THEN RETURN; END IF;
  -- Produk belum punya HPP → jangan kunci (tetap ikut tarif HPP sekarang sampai dikunci)
  IF NOT EXISTS (SELECT 1 FROM hpp_item WHERE produk_id = v_produk) THEN RETURN; END IF;
  INSERT INTO pembantu_kunci_scan (scan_log_id, tenant_id) VALUES (p_scan_id, v_tenant);
  INSERT INTO pembantu_tarif_kunci (scan_log_id, komponen_id, jenis_id, qty, harga_satuan, tarif, tenant_id)
  SELECT p_scan_id, t.komponen_id, t.jenis_id, SUM(t.qty), MAX(t.harga_satuan), SUM(t.tarif), v_tenant
  FROM v_pembantu_tarif_komponen t WHERE t.produk_id = v_produk
  GROUP BY t.komponen_id, t.jenis_id
  HAVING SUM(t.tarif) <> 0;
END $$;

CREATE OR REPLACE FUNCTION public._trg_kunci_tarif_pembantu()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM _kunci_tarif_pembantu(NEW.id);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_kunci_tarif_pembantu ON public.scan_log;
CREATE TRIGGER trg_kunci_tarif_pembantu AFTER INSERT ON public.scan_log
  FOR EACH ROW WHEN (NEW.tahap = 'jahit' AND NEW.tipe = 'selesai')
  EXECUTE FUNCTION public._trg_kunci_tarif_pembantu();

-- Scan yang belum terkunci karena produknya dulu belum punya HPP: kunci begitu HPP produk diisi.
CREATE OR REPLACE FUNCTION public._trg_hpp_kunci_tertunda()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT sl.id FROM scan_log sl JOIN bundle b ON b.id = sl.bundle_id JOIN po_item pi ON pi.id = b.po_item_id
    WHERE pi.produk_id IN (SELECT DISTINCT produk_id FROM baru)
      AND sl.tahap = 'jahit' AND sl.tipe = 'selesai'
      AND NOT EXISTS (SELECT 1 FROM pembantu_kunci_scan k WHERE k.scan_log_id = sl.id)
  LOOP PERFORM _kunci_tarif_pembantu(r.id); END LOOP;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_hpp_kunci_tertunda ON public.hpp_item;
CREATE TRIGGER trg_hpp_kunci_tertunda AFTER INSERT ON public.hpp_item
  REFERENCING NEW TABLE AS baru FOR EACH STATEMENT
  EXECUTE FUNCTION public._trg_hpp_kunci_tertunda();

-- ── Tarif efektif per scan jahit/selesai × jenis: kunci bila ada, selain itu HPP sekarang ──
CREATE OR REPLACE VIEW public.v_pembantu_jatah_scan WITH (security_invoker = on) AS
SELECT sl.id AS scan_log_id, sl.tenant_id, sl.bundle_id, sl.created_at, sl.qty, x.jenis_id, x.tarif, x.terkunci
FROM scan_log sl
JOIN bundle b ON b.id = sl.bundle_id
JOIN po_item pi ON pi.id = b.po_item_id
JOIN LATERAL (
  SELECT k.jenis_id, SUM(k.tarif) AS tarif, true AS terkunci
  FROM pembantu_tarif_kunci k WHERE k.scan_log_id = sl.id
  GROUP BY k.jenis_id HAVING SUM(k.tarif) <> 0
  UNION ALL
  SELECT t.jenis_id, t.tarif, false
  FROM v_pembantu_tarif_produk t
  WHERE t.produk_id = pi.produk_id
    AND NOT EXISTS (SELECT 1 FROM pembantu_kunci_scan ks WHERE ks.scan_log_id = sl.id)
) x ON true
WHERE sl.tahap = 'jahit' AND sl.tipe = 'selesai';

-- ── Backfill: semua scan jahit/selesai yang ada, pakai tarif HPP hari ini ──
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id FROM scan_log WHERE tahap = 'jahit' AND tipe = 'selesai' LOOP
    PERFORM _kunci_tarif_pembantu(r.id);
  END LOOP;
END $$;

-- ── Fungsi jatah membaca tarif terkunci ──
CREATE OR REPLACE FUNCTION public.get_mutasi_saldo_pembantu(p_tenant_id text, p_mulai integer DEFAULT 99, p_tanggal_mulai date DEFAULT '2026-11-14'::date)
 RETURNS TABLE(jenis_id uuid, tanggal date, tipe text, nominal numeric, pcs numeric, ke_saldo numeric, ke_hemat numeric, saldo numeric, hemat_kumulatif numeric, ke_modal numeric, saldo_modal numeric, hemat_final numeric, jatah_2minggu numeric, peringatan boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  r record; v_jenis uuid; v_saldo numeric := 0; v_modal numeric := 0; v_hemat numeric := 0;
  v_pakai numeric; v_dari_modal numeric;
BEGIN
  FOR r IN
    WITH jatah AS (
      SELECT t.jenis_id AS j, (sl.created_at AT TIME ZONE 'Asia/Jakarta')::date AS tgl,
             SUM(sl.qty * t.tarif) AS nom, SUM(sl.qty)::numeric AS q
      FROM scan_log sl JOIN bundle b ON b.id = sl.bundle_id JOIN po_item pi ON pi.id = b.po_item_id
      JOIN po ON po.id = pi.po_id JOIN v_pembantu_jatah_scan t ON t.scan_log_id = sl.id
      WHERE sl.tenant_id = p_tenant_id AND sl.tahap = 'jahit' AND sl.tipe = 'selesai'
        AND (po_nomor(po.no_po) >= p_mulai OR b.id IN (SELECT bundle_id FROM periode_baru_bundle_khusus))
      GROUP BY 1, 2
    ), beli AS (
      SELECT k.pembantu_jenis_id AS j, k.tanggal AS tgl, SUM(k.nominal) AS nom, NULL::numeric AS q
      FROM buku_kas k WHERE k.tenant_id = p_tenant_id AND k.tipe = 'keluar' AND k.kategori = 'Bahan Pembantu'
        AND k.pembantu_jenis_id IS NOT NULL AND k.tanggal >= p_tanggal_mulai GROUP BY 1, 2
    ), potong AS (
      SELECT v.jenis_id AS j, v.tanggal AS tgl, SUM(v.biaya_total) AS nom, SUM(v.qty_pakai) AS q
      FROM potong_variasi v WHERE v.tenant_id = p_tenant_id AND v.dibatalkan_at IS NULL GROUP BY 1, 2
    ), modal AS (
      SELECT a.jenis_id AS j, a.tanggal AS tgl, SUM(a.nominal) AS nom, NULL::numeric AS q
      FROM pembantu_saldo_awal a WHERE a.tenant_id = p_tenant_id GROUP BY 1, 2
    ), semua AS (
      SELECT j, tgl, 'modal'::text AS tp, nom, q, 0 AS grp, 0 AS ord FROM modal
      UNION ALL SELECT j, tgl, 'beli'::text, nom, q, 1, 0 FROM beli
      UNION ALL SELECT j, tgl, 'potong'::text, nom, q, 1, 0 FROM potong
      UNION ALL SELECT j, tgl, 'jatah'::text, nom, q, 1, 1 FROM jatah
    )
    SELECT s.j, s.tgl, s.tp, s.nom, s.q,
      CASE WHEN s.tp = 'beli' THEN COALESCE((
        SELECT SUM(x.nom) FROM jatah x WHERE x.j = s.j AND x.tgl >= s.tgl - 14 AND x.tgl < s.tgl), 0) END AS j2
    FROM semua s ORDER BY s.j, s.grp, s.tgl, s.ord
  LOOP
    IF v_jenis IS DISTINCT FROM r.j THEN v_jenis := r.j; v_saldo := 0; v_modal := 0; v_hemat := 0; END IF;
    jenis_id := r.j; tanggal := r.tgl; tipe := r.tp; nominal := r.nom; pcs := r.q;
    jatah_2minggu := r.j2; peringatan := (r.tp = 'beli' AND v_saldo > r.j2);
    IF r.tp = 'jatah' THEN
      v_pakai := LEAST(v_saldo, r.nom); v_dari_modal := LEAST(v_modal, v_pakai);
      ke_saldo := -v_pakai; ke_hemat := r.nom - v_pakai; ke_modal := -v_dari_modal;
      v_saldo := v_saldo - v_pakai; v_modal := v_modal - v_dari_modal; v_hemat := v_hemat + ke_hemat;
      hemat_final := ke_hemat;
    ELSE
      -- modal / beli / potong: seluruhnya menambah saldo, penghematan lalu tetap (permanen)
      ke_hemat := 0; ke_saldo := r.nom; ke_modal := CASE WHEN r.tp = 'modal' THEN r.nom ELSE 0 END;
      v_saldo := v_saldo + r.nom; v_modal := v_modal + ke_modal;
      hemat_final := 0;
    END IF;
    saldo := v_saldo; hemat_kumulatif := v_hemat; saldo_modal := v_modal;
    RETURN NEXT;
  END LOOP;
END
$function$;

CREATE OR REPLACE FUNCTION public.get_pembantu_per_po(p_tenant_id text, p_mulai integer DEFAULT 99)
 RETURNS TABLE(po_id uuid, no_po text, jenis_id uuid, pcs numeric, jatah numeric, pakai numeric, pakai_lama numeric, hemat numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH per_po AS (
    SELECT po.id AS po_id, po.no_po, t.jenis_id, (sl.created_at AT TIME ZONE 'Asia/Jakarta')::date AS tgl,
           SUM(sl.qty)::numeric AS q, SUM(sl.qty * t.tarif) AS nom
    FROM scan_log sl JOIN bundle b ON b.id = sl.bundle_id JOIN po_item pi ON pi.id = b.po_item_id
    JOIN po ON po.id = pi.po_id JOIN v_pembantu_jatah_scan t ON t.scan_log_id = sl.id
    WHERE sl.tenant_id = p_tenant_id AND sl.tahap = 'jahit' AND sl.tipe = 'selesai'
      AND (po_nomor(po.no_po) >= p_mulai OR b.id IN (SELECT bundle_id FROM periode_baru_bundle_khusus))
    GROUP BY 1, 2, 3, 4
  ), hari AS (
    SELECT m.jenis_id, m.tanggal, m.nominal, -m.ke_saldo AS pakai, -m.ke_modal AS pakai_lama
    FROM get_mutasi_saldo_pembantu(p_tenant_id, p_mulai) m WHERE m.tipe = 'jatah'
  )
  SELECT p.po_id, p.no_po, p.jenis_id, SUM(p.q), SUM(p.nom),
         SUM(CASE WHEN h.nominal > 0 THEN p.nom * h.pakai / h.nominal ELSE 0 END),
         SUM(CASE WHEN h.nominal > 0 THEN p.nom * h.pakai_lama / h.nominal ELSE 0 END),
         SUM(p.nom) - SUM(CASE WHEN h.nominal > 0 THEN p.nom * h.pakai / h.nominal ELSE 0 END)
  FROM per_po p JOIN hari h ON h.jenis_id = p.jenis_id AND h.tanggal = p.tgl
  GROUP BY p.po_id, p.no_po, p.jenis_id
  ORDER BY p.no_po, p.jenis_id;
$function$;

CREATE OR REPLACE FUNCTION public.get_rincian_jatah_pembantu(p_tenant_id text, p_mulai integer DEFAULT 99)
 RETURNS TABLE(jenis_id uuid, artikel text, tarif numeric, pcs numeric, nominal numeric, ukuran text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH dasar AS (
    SELECT t.jenis_id, COALESCE(m.nama, pr.nama) AS artikel, t.tarif, pi.size, SUM(sl.qty)::numeric AS q
    FROM scan_log sl
    JOIN bundle b   ON b.id = sl.bundle_id
    JOIN po_item pi ON pi.id = b.po_item_id
    JOIN po         ON po.id = pi.po_id
    JOIN produk pr  ON pr.id = pi.produk_id
    LEFT JOIN model_produk m ON m.id = pr.model_id
    JOIN v_pembantu_jatah_scan t ON t.scan_log_id = sl.id
    WHERE sl.tenant_id = p_tenant_id AND sl.tahap = 'jahit' AND sl.tipe = 'selesai'
      AND (po_nomor(po.no_po) >= p_mulai OR b.id IN (SELECT bundle_id FROM periode_baru_bundle_khusus))
    GROUP BY 1, 2, 3, 4
  )
  SELECT d.jenis_id, d.artikel, d.tarif, SUM(d.q), SUM(d.q * d.tarif),
         string_agg(COALESCE(d.size, '-') || ' ' || d.q::int, ', '
           ORDER BY COALESCE(array_position(ARRAY['XS','S','M','L','XL','XXL','XXXL','4XL','5XL'], upper(d.size)), 99), d.size)
  FROM dasar d
  GROUP BY d.jenis_id, d.artikel, d.tarif
  ORDER BY d.jenis_id, SUM(d.q) DESC;
$function$;


-- ── Laporan Per PO: perkiraan pembantu pakai tarif terkunci untuk bundle yang sudah selesai jahit ──
CREATE OR REPLACE FUNCTION public.get_laporan_po_perkiraan(p_tenant_id text, p_po_mulai integer DEFAULT NULL::integer)
 RETURNS TABLE(po_id uuid, komponen_id uuid, nama text, kategori text, tahap text, jenis_id uuid, pcs numeric, perkiraan numeric, sisa numeric, pcs_belum numeric, qty_hpp numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH b AS (
    SELECT b.id, pi.po_id, pi.produk_id, p.model_id, b.status_tahap AS st,
           COALESCE((b.status_tahap->'cutting'->>'qty_aktual')::numeric, 0) AS pcs,
           EXISTS (SELECT 1 FROM pemakaian_aksesori pa WHERE pa.bundle_id = b.id) AS ada_aks,
           -- tarif pembantu terkunci saat selesai jahit (scan terakhir bundle ini)
           (SELECT k.scan_log_id FROM pembantu_kunci_scan k JOIN scan_log s ON s.id = k.scan_log_id
             WHERE s.bundle_id = b.id ORDER BY s.created_at DESC LIMIT 1) AS kunci_scan
    FROM bundle b
    JOIN po_item pi ON pi.id = b.po_item_id
    JOIN po ON po.id = pi.po_id
    JOIN produk p ON p.id = pi.produk_id
    WHERE b.tenant_id = p_tenant_id
      AND b.status_tahap->'cutting'->>'status' IN ('selesai', 'partial')
      AND (p_po_mulai IS NULL OR po_nomor(po.no_po) >= p_po_mulai
           OR b.id IN (SELECT bundle_id FROM periode_baru_bundle_khusus))
  ),
  r AS (
    SELECT b.po_id, b.pcs, hk.id AS komponen_id, hk.nama, hk.kategori, hk.tahap_produksi::text AS tahap,
           CASE WHEN am.id IS NOT NULL THEN am.jenis_id ELSE ad.jenis_id END AS jenis_id,
           b.pcs * hi.qty * hi.harga_satuan AS nilai,
           b.pcs * hi.qty AS qty_hpp,
           CASE
             WHEN hk.tahap_produksi IS NOT NULL
               THEN COALESCE(b.st -> hk.tahap_produksi::text ->> 'status', '') <> 'selesai'
             WHEN COALESCE(am.jenis_id, ad.jenis_id) IS NOT NULL
               THEN COALESCE(b.st -> 'jahit' ->> 'status', '') <> 'selesai'
             WHEN hk.kategori = 'bahan_baku' AND hk.nama <> 'HPP Bahan'
               THEN NOT b.ada_aks
             ELSE false
           END AS belum
    FROM b
    JOIN hpp_item hi ON hi.produk_id = b.produk_id
    JOIN hpp_komponen hk ON hk.id = hi.komponen_id
    LEFT JOIN pembantu_aturan am ON am.komponen_id = hi.komponen_id AND am.model_id = b.model_id AND am.tenant_id = p_tenant_id
    LEFT JOIN pembantu_aturan ad ON ad.komponen_id = hi.komponen_id AND ad.model_id IS NULL AND ad.tenant_id = p_tenant_id
    WHERE b.pcs > 0
      -- komponen pembantu pada bundle yang tarifnya sudah terkunci → diambil dari kunci (di bawah)
      AND NOT (b.kunci_scan IS NOT NULL AND COALESCE(am.jenis_id, ad.jenis_id) IS NOT NULL)
    UNION ALL
    SELECT b.po_id, b.pcs, hk.id, hk.nama, hk.kategori, hk.tahap_produksi::text, k.jenis_id,
           b.pcs * k.tarif, b.pcs * k.qty,
           CASE WHEN hk.tahap_produksi IS NOT NULL
                  THEN COALESCE(b.st -> hk.tahap_produksi::text ->> 'status', '') <> 'selesai'
                ELSE COALESCE(b.st -> 'jahit' ->> 'status', '') <> 'selesai' END
    FROM b
    JOIN pembantu_tarif_kunci k ON k.scan_log_id = b.kunci_scan
    JOIN hpp_komponen hk ON hk.id = k.komponen_id
    WHERE b.pcs > 0
  )
  SELECT po_id, komponen_id, nama, kategori, tahap, jenis_id,
         SUM(pcs), ROUND(SUM(nilai), 2),
         ROUND(SUM(CASE WHEN belum THEN nilai ELSE 0 END), 2),
         SUM(CASE WHEN belum THEN pcs ELSE 0 END),
         SUM(qty_hpp)
  FROM r
  GROUP BY 1, 2, 3, 4, 5, 6
  HAVING SUM(nilai) <> 0
$function$;

-- ── Rincian jatah: tampilkan juga tarif HPP sekarang (pembanding tarif terkunci) ──
DROP FUNCTION IF EXISTS public.get_rincian_jatah_pembantu(text, integer);
CREATE FUNCTION public.get_rincian_jatah_pembantu(p_tenant_id text, p_mulai integer DEFAULT 99)
 RETURNS TABLE(jenis_id uuid, artikel text, tarif numeric, pcs numeric, nominal numeric, ukuran text, tarif_sekarang numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH dasar AS (
    SELECT t.jenis_id, COALESCE(m.nama, pr.nama) AS artikel, t.tarif, pi.size, SUM(sl.qty)::numeric AS q,
           MAX(COALESCE(ts.tarif, 0)) AS ts
    FROM scan_log sl
    JOIN bundle b   ON b.id = sl.bundle_id
    JOIN po_item pi ON pi.id = b.po_item_id
    JOIN po         ON po.id = pi.po_id
    JOIN produk pr  ON pr.id = pi.produk_id
    LEFT JOIN model_produk m ON m.id = pr.model_id
    JOIN v_pembantu_jatah_scan t ON t.scan_log_id = sl.id
    LEFT JOIN v_pembantu_tarif_produk ts ON ts.produk_id = pi.produk_id AND ts.jenis_id = t.jenis_id
    WHERE sl.tenant_id = p_tenant_id AND sl.tahap = 'jahit' AND sl.tipe = 'selesai'
      AND (po_nomor(po.no_po) >= p_mulai OR b.id IN (SELECT bundle_id FROM periode_baru_bundle_khusus))
    GROUP BY 1, 2, 3, 4
  )
  SELECT d.jenis_id, d.artikel, d.tarif, SUM(d.q), SUM(d.q * d.tarif),
         string_agg(COALESCE(d.size, '-') || ' ' || d.q::int, ', '
           ORDER BY COALESCE(array_position(ARRAY['XS','S','M','L','XL','XXL','XXXL','4XL','5XL'], upper(d.size)), 99), d.size),
         MAX(d.ts)
  FROM dasar d
  GROUP BY d.jenis_id, d.artikel, d.tarif
  ORDER BY d.jenis_id, SUM(d.q) DESC;
$function$;
GRANT EXECUTE ON FUNCTION public.get_rincian_jatah_pembantu(text, integer) TO authenticated, service_role;
