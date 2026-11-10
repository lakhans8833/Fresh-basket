-- 10 Nov 2026 (owner's request): attach 3 more CC0 product photos (apps/web/public/images/products, sources in
-- LICENSES.md there) and restock spinach to 5 kg.
-- Data only, idempotent:
--   * a photo row is added only for a product that still has NO photo (photos set in admin are never touched);
--   * spinach is set to 5 kg only while its stock is still at most 500 g (a restock done in admin meanwhile wins).
-- Products missing in a database (fresh dev/test DBs) are simply skipped.

insert into public.product_images (product_id, url, alt, sort_order)
select p.id, '/images/products/' || p.slug || '.webp', p.name, 0
  from public.products p
 where p.slug in ('daily-sabzi-combo', 'bottle-gourd', 'sarson-saag')
   and not exists (select 1 from public.product_images i where i.product_id = p.id);

-- Stock ledger label for the change below (see log_stock_movement()).
select set_config('fb.stock_reason', 'admin_edit', true);
update public.products set stock_grams = 5000, updated_at = now()
 where slug = 'spinach' and coalesce(stock_grams, 0) <= 500;

-- Rollback:
--   delete from public.product_images i using public.products p
--    where p.id = i.product_id and p.slug in ('daily-sabzi-combo', 'bottle-gourd', 'sarson-saag')
--      and i.url = '/images/products/' || p.slug || '.webp';
--   update public.products set stock_grams = 500 where slug = 'spinach';  -- only if nothing was sold since
