-- 19 Des 2026: Uang makan jahit per penjahit, untuk ditambahkan ke angka
-- "Perlu Dibayar" di Overview Pekerja (TAMPILAN saja — pelunasan tetap upah).
-- Baris dasarnya dipindah ke _uang_makan_jahit_baris supaya tabel per kategori
-- dan angka per penjahit selalu sama sumbernya.

CREATE OR REPLACE FUNCTION public._uang_makan_jahit_baris(p_dari date, p_sampai date, p_tenant_id text)
 RETURNS TABLE(karyawan_id uuid, kategori text, tarif numeric, model text, qty int)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
WITH jahit AS (
  -- Sudah selesai dijahit, upah belum lunas
  SELECT k.id AS karyawan_id, b.po_item_id, COALESCE(sl.qty, 0) AS qty
  FROM gaji_ledger g
  JOIN karyawan k ON k.id = g.karyawan_id
  JOIN bundle b ON b.id::text = g.sumber_id
  LEFT JOIN LATERAL (
    SELECT s.qty FROM scan_log s
    WHERE s.bundle_id = b.id AND s.tahap::text = 'jahit'
      AND s.tipe = 'selesai' AND s.tenant_id = p_tenant_id
    ORDER BY s.created_at DESC LIMIT 1
  ) sl ON TRUE
  WHERE g.tenant_id = p_tenant_id AND g.status = 'belum_lunas'
    AND g.tanggal BETWEEN p_dari AND p_sampai
    AND split_part(g.keterangan, ' ', 2) = 'jahit'
    AND g.tipe IN ('selesai', 'rework')
  UNION ALL
  -- Sedang dijahit (diterima penjahit, belum discan selesai)
  SELECT k.id, b.po_item_id, COALESCE((b.status_tahap -> 'jahit' ->> 'qty_terima')::int, 0)
  FROM bundle b
  JOIN karyawan k ON k.id = (b.status_tahap -> 'jahit' ->> 'karyawan_id')::uuid
  JOIN po_item pi ON pi.id = b.po_item_id
  WHERE b.tenant_id = p_tenant_id
    AND (b.status_tahap -> 'jahit' ->> 'status') = 'terima'
    AND (b.status_tahap -> 'jahit' ->> 'waktu_terima')::timestamptz >= p_dari::date
    AND (b.status_tahap -> 'jahit' ->> 'waktu_terima')::timestamptz <= (p_sampai::date + 1)
    AND EXISTS (
      SELECT 1 FROM hpp_item hi JOIN hpp_komponen hk ON hk.id = hi.komponen_id
      WHERE hi.produk_id = pi.produk_id AND hi.tenant_id = p_tenant_id
        AND hk.tahap_produksi::text = 'jahit'
    )
    AND NOT EXISTS (
      SELECT 1 FROM gaji_ledger gl
      WHERE gl.tenant_id = p_tenant_id AND gl.sumber_id = b.id::text
        AND gl.keterangan LIKE 'Upah jahit - %'
        AND gl.status <> 'cancelled'
    )
),
dengan_tarif AS (
  SELECT j.karyawan_id,
         COALESCE(kp.nama, 'Tanpa kategori') AS kategori,
         COALESCE(mk.tarif, 0) AS tarif,
         COALESCE(mp.nama, '-') AS model,
         j.qty
  FROM jahit j
  JOIN po_item pi ON pi.id = j.po_item_id
  LEFT JOIN produk pr ON pr.id = pi.produk_id
  LEFT JOIN model_produk mp ON mp.id = pr.model_id
  LEFT JOIN kategori_produk kp ON kp.id = mp.kategori_id
  LEFT JOIN LATERAL (
    SELECT SUM(hi.qty * hi.harga_satuan) AS tarif
    FROM hpp_item hi JOIN hpp_komponen hk ON hk.id = hi.komponen_id AND hk.nama = 'Makan'
    WHERE hi.produk_id = pi.produk_id AND hi.tenant_id = p_tenant_id
  ) mk ON TRUE
  WHERE j.qty > 0
)
SELECT karyawan_id, kategori, tarif, model, qty::int FROM dengan_tarif;
$function$;

CREATE OR REPLACE FUNCTION public.uang_makan_jahit_periode(p_dari date, p_sampai date, p_tenant_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
WITH per_model AS (
  SELECT kategori, tarif, model, SUM(qty)::int AS pcs
  FROM _uang_makan_jahit_baris(p_dari, p_sampai, p_tenant_id) GROUP BY 1, 2, 3
)
SELECT COALESCE(jsonb_agg(to_jsonb(x) ORDER BY x.total DESC, x.kategori), '[]'::jsonb)
FROM (
  SELECT kategori, tarif, SUM(pcs)::int AS pcs, (SUM(pcs) * tarif)::numeric AS total,
         jsonb_agg(jsonb_build_object('model', model, 'pcs', pcs) ORDER BY pcs DESC, model) AS model
  FROM per_model
  GROUP BY kategori, tarif
) x;
$function$;

CREATE OR REPLACE FUNCTION public.uang_makan_jahit_per_pekerja(p_dari date, p_sampai date, p_tenant_id text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
SELECT COALESCE(jsonb_object_agg(karyawan_id, total), '{}'::jsonb)
FROM (
  SELECT karyawan_id, SUM(qty * tarif)::numeric AS total
  FROM _uang_makan_jahit_baris(p_dari, p_sampai, p_tenant_id)
  GROUP BY karyawan_id
) x;
$function$;
