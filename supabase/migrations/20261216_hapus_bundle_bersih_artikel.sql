-- Hapus bundle Menunggu + artikel (po_item) yang jadi kosong karenanya, atomik
-- dan tercatat di audit_log. Sebelumnya artikel kosong tertinggal sehingga
-- muncul dobel di Daftar Artikel PO, menggelembungkan qty pesanan, dan menahan
-- PO agar tidak pernah otomatis selesai (kasus PO-0104, 14 Des 2026).

CREATE OR REPLACE FUNCTION public.hapus_bundle_menunggu(p_bundle_ids uuid[], p_tenant_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_items     uuid[];
  v_hapus     uuid[];
  v_bundle    jsonb;
  v_artikel   jsonb;
  v_target    text;
BEGIN
  IF COALESCE(get_current_user_role(), '') <> 'owner' THEN
    RAISE EXCEPTION 'Hanya owner yang bisa menghapus bundle';
  END IF;

  -- Kunci artikelnya dulu supaya dua penghapusan bersamaan tidak saling melewatkan
  PERFORM 1 FROM po_item
  WHERE tenant_id = p_tenant_id
    AND id IN (SELECT po_item_id FROM bundle WHERE id = ANY(p_bundle_ids) AND tenant_id = p_tenant_id)
  ORDER BY id FOR UPDATE;

  -- Hanya yang belum punya data cutting sama sekali
  SELECT array_agg(b.id), array_agg(DISTINCT b.po_item_id),
         jsonb_agg(jsonb_build_object('barcode', b.barcode, 'qty_rencana', b.qty_rencana)),
         string_agg(DISTINCT b.no_po, ', ')
    INTO v_hapus, v_items, v_bundle, v_target
  FROM (
    SELECT x.id, x.po_item_id, x.barcode, x.qty_rencana, p.no_po
    FROM bundle x JOIN po p ON p.id = x.po_id
    WHERE x.id = ANY(p_bundle_ids) AND x.tenant_id = p_tenant_id
      AND x.status_tahap->'cutting' IS NULL
      AND x.surat_jalan_id IS NULL
    FOR UPDATE OF x
  ) b;

  IF v_hapus IS NULL THEN
    RAISE EXCEPTION 'Tidak ada bundle yang bisa dihapus. Pastikan status masih Menunggu.';
  END IF;

  DELETE FROM bundle WHERE id = ANY(v_hapus);

  WITH del AS (
    DELETE FROM po_item i
    WHERE i.id = ANY(v_items)
      AND NOT EXISTS (SELECT 1 FROM bundle b WHERE b.po_item_id = i.id)
      AND NOT EXISTS (SELECT 1 FROM pemakaian_bahan pb WHERE pb.po_item_id = i.id)
    RETURNING i.*
  )
  SELECT COALESCE(jsonb_agg(to_jsonb(del)), '[]'::jsonb) INTO v_artikel FROM del;

  INSERT INTO audit_log (user_id, modul, aksi, target, metadata, tenant_id)
  VALUES (auth.uid(), 'produksi', 'Hapus Bundle Menunggu', v_target,
    jsonb_build_object('bundle', v_bundle, 'artikel_dihapus', v_artikel), p_tenant_id);

  RETURN jsonb_build_object('jumlah_bundle', cardinality(v_hapus),
                            'jumlah_artikel', jsonb_array_length(v_artikel));
END;
$function$;

REVOKE ALL ON FUNCTION public.hapus_bundle_menunggu(uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hapus_bundle_menunggu(uuid[], text) TO authenticated, service_role;

-- Bersihkan artikel kosong PO-0104 (no. urut 813–821). Salinan barisnya
-- disimpan di audit_log. Aman dijalankan ulang (tidak melakukan apa-apa).
WITH del AS (
  DELETE FROM po_item i
  USING po p
  WHERE p.id = i.po_id AND p.no_po = 'PO-0104' AND i.tenant_id = 'STX-001'
    AND i.no_urut_global BETWEEN 813 AND 821
    AND NOT EXISTS (SELECT 1 FROM bundle b WHERE b.po_item_id = i.id)
    AND NOT EXISTS (SELECT 1 FROM pemakaian_bahan pb WHERE pb.po_item_id = i.id)
  RETURNING i.*
)
INSERT INTO audit_log (user_id, modul, aksi, target, metadata, tenant_id)
SELECT (SELECT created_by FROM po WHERE no_po = 'PO-0104' AND tenant_id = 'STX-001'), 'produksi', 'Bersihkan Artikel Kosong', 'PO-0104',
       jsonb_build_object('artikel_dihapus', jsonb_agg(to_jsonb(del)),
                          'oleh', 'skrip migrasi 20261216', 'alasan', 'input dobel 14 Des 2026, semua bundle sudah dihapus'), 'STX-001'
FROM del HAVING count(*) > 0;
