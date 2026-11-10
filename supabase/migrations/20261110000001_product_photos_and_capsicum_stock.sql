-- 10 Nov 2026 (owner's request): attach the CC0 / public-domain product photos added in PR #38
-- (apps/web/public/images/products/<slug>.webp, sources in LICENSES.md there) and restock capsicum to 5 kg.
-- Data only, idempotent:
--   * a photo row is added only for a product that still has NO photo (photos set in admin are never touched);
--   * capsicum is set to 5 kg only while its stock is still 0 (a restock done meanwhile in admin wins).
-- Products missing in a database (fresh dev/test DBs) are simply skipped.

insert into public.product_images (product_id, url, alt, sort_order)
select p.id, '/images/products/' || p.slug || '.webp', p.name, 0
  from public.products p
 where p.slug in ('amla','arbi','beetroot','brinjal','chikoo','dragon-fruit','fruit-basket-combo','grapes-green','juice-combo',
                  'kinnow','kundru','lobia','mixed-veg-cut','moong-sprouts','raw-banana','strawberry','tinda','weekly-veg-basket')
   and not exists (select 1 from public.product_images i where i.product_id = p.id);

-- Stock ledger label for the change below (see log_stock_movement()).
select set_config('fb.stock_reason', 'admin_edit', true);
update public.products set stock_grams = 5000, updated_at = now()
 where slug = 'capsicum' and coalesce(stock_grams, 0) = 0;

-- Rollback:
--   delete from public.product_images where url like '/images/products/%.webp' and sort_order = 0
--     and url = '/images/products/' || (select slug from public.products where id = product_id) || '.webp';
--   update public.products set stock_grams = 0 where slug = 'capsicum';  -- only if nothing was sold since
