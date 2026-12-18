-- 19 Des 2026: atas permintaan user, komponen HPP "Makan" seluruh kategori Jacket = 3.000 / pcs
-- (Noir & Raizen sebelumnya 2.500, El Anorax 0). Google Sheet perlu disamakan manual.

CREATE TABLE IF NOT EXISTS hpp_item_makan_jacket_backup_20261219 AS
SELECT hi.*
FROM hpp_item hi
JOIN hpp_komponen k ON k.id = hi.komponen_id AND k.nama = 'Makan'
JOIN produk p ON p.id = hi.produk_id
JOIN model_produk m ON m.id = p.model_id
JOIN kategori_produk kp ON kp.id = m.kategori_id AND kp.nama = 'Jacket';

UPDATE hpp_item hi
SET harga_satuan = 3000
FROM hpp_komponen k, produk p, model_produk m, kategori_produk kp
WHERE k.id = hi.komponen_id AND k.nama = 'Makan'
  AND p.id = hi.produk_id
  AND m.id = p.model_id
  AND kp.id = m.kategori_id AND kp.nama = 'Jacket'
  AND hi.harga_satuan IS DISTINCT FROM 3000;
