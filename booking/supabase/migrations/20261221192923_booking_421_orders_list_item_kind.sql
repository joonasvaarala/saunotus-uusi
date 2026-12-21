-- booking_421: booking.admin_list_orders -> erota koulutukset (kind = 'training') items_preview:ssä tilauskorttien ikoneja varten (KOO-56)
-- Suorituskyky: items_preview kootaan LATERAL-kyselyllä vasta rajatulle sivulle (sliced, oletus 25 riviä).
-- Taaksepäin yhteensopiva: kaikki aiemmat kentät ja parametrit pysyvät täsmälleen ennallaan.

CREATE OR REPLACE FUNCTION booking.admin_list_orders(
  p_search text DEFAULT NULL::text,
  p_status text DEFAULT NULL::text,
  p_payment_status text DEFAULT NULL::text,
  p_source text DEFAULT NULL::text,
  p_native boolean DEFAULT NULL::boolean,
  p_date_field text DEFAULT 'created'::text,
  p_from date DEFAULT NULL::date,
  p_to date DEFAULT NULL::date,
  p_sort text DEFAULT 'created_desc'::text,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_payment_filter text DEFAULT 'paid'::text,
  p_payment_filters text[] DEFAULT NULL::text[]
)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_s text := nullif(btrim(coalesce(p_search, '')), '');
  v_num bigint;
  v_like text;
  v_total int;
  v_rows jsonb;
  v_lim int := coalesce(p_limit, 50);
  v_off int := greatest(coalesce(p_offset, 0), 0);
  v_pf text := coalesce(nullif(btrim(p_payment_filter), ''), 'paid');
  v_pfs text[];
begin
  perform booking._require_staff();
  if p_sort is null or p_sort not in ('created_desc','created_asc','order_no_desc','order_no_asc','total_desc','total_asc','start_desc','start_asc','paid_desc','paid_asc','unpaid_desc') then
    perform booking._err('invalid_sort', 'Tuntematon lajittelu'); end if;
  if v_lim < 1 or v_lim > 200 then perform booking._err('invalid_param', 'p_limit 1–200'); end if;
  if coalesce(p_date_field, 'created') not in ('created','start') then perform booking._err('invalid_param', 'p_date_field: created|start'); end if;
  if v_pf not in ('paid','unpaid','all','refunded','cancelled','invoiced','archived') then
    perform booking._err('invalid_param', 'p_payment_filter: paid|unpaid|all|refunded|cancelled|invoiced|archived'); end if;
  -- booking_277: monivalinta. Ei-tyhjä p_payment_filters ohittaa p_payment_filter-arvon; tilat yhdistetään OR-ehdolla.
  -- NULL tai tyhjä taulukko = vanha käytös (yksi p_payment_filter, oletus paid).
  if p_payment_filters is not null and cardinality(p_payment_filters) > 0 then
    select array_agg(distinct coalesce(btrim(x), '')) into v_pfs from unnest(p_payment_filters) as u(x);
    if exists (select 1 from unnest(v_pfs) as u(x) where x not in ('paid','unpaid','all','refunded','cancelled','invoiced','archived')) then
      perform booking._err('invalid_param', 'p_payment_filters: paid|unpaid|all|refunded|cancelled|invoiced|archived'); end if;
  else
    v_pfs := array[v_pf];
  end if;
  if v_s ~ '^\d{1,12}$' then v_num := v_s::bigint; end if;
  if v_s is not null then v_like := '%' || replace(replace(replace(v_s, '\', '\\'), '%', '\%'), '_', '\_') || '%'; end if;
  with base as (
    select o.id, o.order_no, o.johku_order_no, o.created_at, o.status, o.payment_status, o.source_channel, (o.external_source is null) as is_native, o.total_gross,
           pp.paid, pp.refunded, pp.pc, pp.lp, rr.fs, rr.le, rr.cnt, rcc.rc,
           inv.id as invoice_id, inv.invoice_no, inv.status as invoice_status, inv.kind as invoice_kind,
           case when o.status in ('cancelled','expired','draft') then 0 else greatest(o.total_gross - (pp.paid - pp.refunded), 0) end as unpaid,
           c.id as cid, c.name as cname, c.company as ccompany, o.customer_kind,
           o.archived_at
      from booking.orders o
      left join booking.customers c on c.id = o.customer_id
      left join lateral (select min(r.starts_at) fs, max(r.ends_at) le, count(*) cnt from booking.reservations r where r.order_id = o.id and r.hidden_at is null) rr on true
      left join lateral (select coalesce(sum(p.amount) filter (where p.status in ('paid','partially_refunded','refunded')), 0) paid, coalesce(sum(p.refunded_amount), 0) refunded,
                                count(*) filter (where p.status in ('paid','partially_refunded','refunded')) pc, max(p.paid_at) lp
                           from booking.payments p where p.order_id = o.id) pp on true
      left join lateral (select count(*) rc from booking.receipts x where x.order_id = o.id) rcc on true
      left join lateral (
        select i.id,
               i.invoice_no,
               case
                 when i.status = 'sent' and i.due_date < (timezone('Europe/Helsinki', now()))::date
                 then 'overdue'
                 else i.status
               end as status,
               i.kind
          from booking.invoices i
         where i.order_id = o.id
         order by case when i.status = 'voided' then 1 else 0 end,
                  i.created_at desc,
                  i.id desc
         limit 1
      ) inv on true
     where (p_status is null or o.status = p_status)
       and (p_payment_status is null or o.payment_status = p_payment_status)
       and (p_source is null or o.source_channel = p_source)
       and (p_native is null or (o.external_source is null) = p_native)
       -- booking_279: arkistoitu (poistettu maksamaton) vain kun 'archived' on valittuna, tarkassa numerohaussa tai jos sille on kirjattu maksu (myöhäinen maksu näkyy)
       and (o.archived_at is null or 'archived' = any(v_pfs) or pp.pc > 0 or (v_num is not null and (o.order_no = v_num or o.johku_order_no = v_num)))
       and (v_s is null or (v_num is not null and (o.order_no = v_num or o.johku_order_no = v_num))
            or (v_num is null and (c.name ilike v_like or c.email ilike v_like or c.phone ilike v_like or c.company ilike v_like)))
       and (p_from is null or case when coalesce(p_date_field, 'created') = 'created' then (o.created_at at time zone 'Europe/Helsinki')::date else (rr.fs at time zone 'Europe/Helsinki')::date end >= p_from)
       and (p_to   is null or case when coalesce(p_date_field, 'created') = 'created' then (o.created_at at time zone 'Europe/Helsinki')::date else (rr.fs at time zone 'Europe/Helsinki')::date end <= p_to)
       and ('all' = any(v_pfs)
            or ('paid' = any(v_pfs) and o.payment_status in ('paid','partially_refunded')
                and o.status not in ('cancelled','expired')
                and (case when pp.pc > 0 then pp.paid - pp.refunded
                          when o.payment_status in ('paid','partially_refunded') then o.total_gross
                          else 0 end) > 0.004)
            or ('unpaid' = any(v_pfs) and o.payment_status in ('unpaid','pending','failed','partially_paid')
                and o.status not in ('cancelled','expired'))
            or ('refunded' = any(v_pfs) and o.payment_status in ('refunded','partially_refunded'))
            or ('cancelled' = any(v_pfs) and o.status in ('cancelled','expired'))
            or ('invoiced' = any(v_pfs) and o.payment_status = 'invoiced' and o.status not in ('cancelled','expired'))
            or ('archived' = any(v_pfs) and o.archived_at is not null))
  ), page as (
    select b.*, row_number() over (order by
        case when p_sort = 'created_asc' then b.created_at end asc, case when p_sort = 'created_desc' then b.created_at end desc,
        case when p_sort = 'order_no_asc' then b.order_no end asc, case when p_sort = 'order_no_desc' then b.order_no end desc,
        case when p_sort = 'total_asc' then b.total_gross end asc, case when p_sort = 'total_desc' then b.total_gross end desc,
        case when p_sort = 'start_asc' then b.fs end asc nulls last, case when p_sort = 'start_desc' then b.fs end desc nulls last,
        case when p_sort = 'paid_asc' then b.lp end asc nulls last, case when p_sort = 'paid_desc' then b.lp end desc nulls last,
        case when p_sort = 'unpaid_desc' then b.unpaid end desc, b.id desc) as rn
      from base b
  ), sliced as (
    select p.*
      from page p
     where p.rn > v_off and p.rn <= v_off + v_lim
  )
  select (select count(*) from base),
         coalesce(jsonb_agg(jsonb_build_object(
           'order_id', p.id, 'order_no', p.order_no, 'johku_order_no', p.johku_order_no, 'created_at', p.created_at, 'status', p.status,
           'payment_status', p.payment_status, 'source_channel', p.source_channel, 'is_native', p.is_native, 'total', p.total_gross, 'paid', p.paid, 'refunded', p.refunded,
           'unpaid', p.unpaid, 'customer_id', p.cid, 'customer_name', p.cname, 'customer_company', p.ccompany, 'customer_kind', p.customer_kind, 'first_start', p.fs, 'last_end', p.le,
           'reservation_count', p.cnt, 'payment_count', p.pc, 'last_paid_at', p.lp, 'receipt_count', p.rc,
           'invoice_id', p.invoice_id, 'invoice_no', p.invoice_no, 'invoice_status', p.invoice_status, 'invoice_kind', p.invoice_kind,
           'archived_at', p.archived_at, 'archived_late_paid', p.archived_at is not null and p.pc > 0,
           'items_preview', coalesce(it.items_preview, '[]'::jsonb),
           'item_count', coalesce(it.item_count, 0)
         ) order by p.rn), '[]'::jsonb)
    into v_total, v_rows
    from sliced p
    left join lateral (
      with raw_items as (
        select
          oi.id as sort_id,
          case
            when oi.kind = 'gift_card' or kp.category = 'gift_card' then 'gift_card'
            when kp.category = 'training'
                 or exists (select 1 from booking.training_participants tp where tp.order_id = p.id) then 'training'
            when oi.kind = 'reservation' then 'reservation'
            else coalesce(oi.kind, 'product')
          end as kind,
          greatest(coalesce(oi.quantity, 1), 1)::int as qty,
          case
            when oi.kind = 'gift_card' then
              coalesce(
                nullif(btrim(gc_info.pkg_name), ''),
                nullif(btrim(gc_info.gc_prod_name), ''),
                nullif(btrim(kp.name), ''),
                nullif(btrim(regexp_replace(coalesce(oi.product_name, ''), '\s*\(monikäyttöinen arvoseteli,\s*ei ALV\)\s*$', '', 'i')), ''),
                'Lahjakortti'
              )
            else
              coalesce(
                nullif(btrim(oi.product_name), ''),
                nullif(btrim(kp.name), ''),
                coalesce(oi.kind, 'Tuote')
              )
          end as name,
          gc_info.gc_kind,
          case
            when oi.kind = 'gift_card' then gc_info.persons
            when oi.kind = 'reservation' then res_info.persons
            else null
          end as persons,
          case
            when oi.kind = 'gift_card' then coalesce(gc_info.initial_amount, oi.unit_price_gross, oi.line_total_gross)
            else null
          end as amount
        from booking.order_items oi
        left join kb.products kp on kp.id = oi.product_id
        left join lateral (
          select
            gc.kind as gc_kind,
            gcp.name as pkg_name,
            gp.name as gc_prod_name,
            gc.persons,
            gc.initial_amount
          from booking.gift_cards gc
          left join booking.gift_card_packages gcp on gcp.code = gc.package_code
          left join kb.products gp on gp.id = gc.product_id
          where gc.purchase_order_item_id = oi.id
             or (oi.gift_card_id is not null and gc.id = oi.gift_card_id)
             or (gc.purchase_order_id = p.id and gc.purchase_order_item_id is null)
          order by
            case when gc.purchase_order_item_id = oi.id then 0
                 when oi.gift_card_id is not null and gc.id = oi.gift_card_id then 1
                 else 2 end,
            gc.id
          limit 1
        ) gc_info on oi.kind = 'gift_card'
        left join lateral (
          select max(r.persons)::int as persons
          from booking.reservations r
          where r.order_item_id = oi.id and r.hidden_at is null
        ) res_info on oi.kind = 'reservation'
        where oi.order_id = p.id
          and coalesce(oi.kind, '') <> 'discount'
      ),
      fallback_gc as (
        select
          min(gc.id) as sort_id,
          'gift_card'::text as kind,
          count(*)::int as qty,
          coalesce(
            nullif(btrim(gcp.name), ''),
            nullif(btrim(gp.name), ''),
            'Lahjakortti'
          ) as name,
          gc.kind as gc_kind,
          gc.persons,
          gc.initial_amount as amount
        from booking.gift_cards gc
        left join booking.gift_card_packages gcp on gcp.code = gc.package_code
        left join kb.products gp on gp.id = gc.product_id
        where gc.purchase_order_id = p.id
          and not exists (select 1 from raw_items)
        group by
          coalesce(nullif(btrim(gcp.name), ''), nullif(btrim(gp.name), ''), 'Lahjakortti'),
          gc.kind, gc.persons, gc.initial_amount
      ),
      combined as (
        select * from raw_items
        union all
        select * from fallback_gc
      ),
      ordered as (
        select *, row_number() over (
          order by case kind when 'training' then 0 when 'reservation' then 1 when 'gift_card' then 2 when 'product' then 3 when 'addon' then 4 else 5 end, sort_id
        ) as rn
        from combined
      )
      select
        count(*)::int as item_count,
        coalesce(
          jsonb_agg(
            jsonb_strip_nulls(jsonb_build_object(
              'name', o2.name,
              'kind', o2.kind,
              'gc_kind', o2.gc_kind,
              'qty', o2.qty,
              'persons', o2.persons,
              'amount', o2.amount
            )) order by o2.rn
          ) filter (where o2.rn <= 5),
          '[]'::jsonb
        ) as items_preview
      from ordered o2
    ) it on true;
  return jsonb_build_object('total', v_total, 'rows', v_rows);
end $function$;
