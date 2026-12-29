-- t430b: tallennettu unit_price/base eroaa rivin hinnasta.
-- LEGACY-tapaukset voi ajaa sekä ennen booking_430:tä että sen jälkeen:
-- ennen migraatiota set local t430.phase = 'before'; ohittaa NEW-tapaukset.
create temp table t430b_r(ok boolean, label text) on commit drop;
do $t$
declare
 c jsonb; v_cust bigint; v_space bigint; v_o bigint; v_oi bigint; v_rid bigint; v_tok uuid;
 v_card bigint; v_code text; v_out jsonb; v_n int := 0;
 v_day date; v_start timestamptz; v_pk booking.gift_card_packages;
 v_discount numeric; v_total numeric; v_before numeric; v_balance numeric; v_meta jsonb;
 v_phase text := coalesce(current_setting('t430.phase',true),'after');
 v_cases jsonb := $cases$
[
{"label":"NEW decimal unit_price differs from line per person","pkg":"xmas26_peat_mask_2","persons":2,"total":70,"pb":{"mode":"per_person","unit_price":27.5},"discount":6,"paid":79,"card_left":0,"product":1,"addon":30},
{"label":"NEW integer unit_price differs from line per person","pkg":"xmas26_peat_mask_2","persons":2,"total":70,"pb":{"mode":"per_person","unit_price":27},"discount":5,"paid":79,"card_left":0,"product":1,"addon":30},
{"label":"NEW string decimal unit_price","pkg":"xmas26_peat_mask_2","persons":2,"total":70,"pb":{"mode":"per_person","unit_price":"28.00"},"discount":7,"paid":79,"card_left":0,"product":1,"addon":30},
{"label":"NEW missing unit_price fallback","pkg":"xmas26_peat_mask_2","persons":2,"total":56,"pb":{"mode":"per_person"},"discount":7,"paid":79,"card_left":0,"product":1,"addon":30},
{"label":"NEW invalid unit_price fallback","pkg":"xmas26_peat_mask_2","persons":2,"total":56,"pb":{"mode":"per_person","unit_price":"invalid"},"discount":7,"paid":79,"card_left":0,"product":1,"addon":30},
{"label":"NEW unit_price above line per person is capped","pkg":"xmas26_peat_mask_2","persons":2,"total":56,"pb":{"mode":"per_person","unit_price":35},"discount":7,"paid":79,"card_left":0,"product":1,"addon":30},
{"label":"LEGACY mv_yleiset_mato decimal unit_price differs from line per person","pkg":"mv_yleiset_mato","persons":2,"total":70,"pb":{"mode":"per_person","unit_price":27.5},"discount":5,"paid":50,"card_left":0,"product":1,"addon":0},
{"label":"LEGACY mv_yleiset_mato integer unit_price differs from line per person","pkg":"mv_yleiset_mato","persons":2,"total":70,"pb":{"mode":"per_person","unit_price":27},"discount":4,"paid":50,"card_left":0,"product":2,"addon":0},
{"label":"LEGACY mv_yleiset_mato normal price","pkg":"mv_yleiset_mato","persons":2,"total":58,"pb":{"mode":"per_person","unit_price":29},"discount":8,"paid":50,"card_left":0,"product":1,"addon":0},
{"label":"LEGACY mv_yleiset_mato premium price capped","pkg":"mv_yleiset_mato","persons":2,"total":70,"pb":{"mode":"per_person","unit_price":35},"discount":8,"paid":50,"card_left":0,"product":5,"addon":0},
{"label":"LEGACY mv_yleiset_mato below card unit value","pkg":"mv_yleiset_mato","persons":2,"total":56,"pb":{"mode":"per_person","unit_price":24},"discount":0,"paid":48,"card_left":2,"product":1,"addon":0},
{"label":"LEGACY mv_yleiset_mato missing unit_price fallback","pkg":"mv_yleiset_mato","persons":2,"total":56,"pb":{"mode":"per_person"},"discount":6,"paid":50,"card_left":0,"product":1,"addon":0},
{"label":"LEGACY mv_yleiset_mato invalid unit_price fallback","pkg":"mv_yleiset_mato","persons":2,"total":56,"pb":{"mode":"per_person","unit_price":"27x"},"discount":6,"paid":50,"card_left":0,"product":1,"addon":0},
{"label":"LEGACY mv_yleiset_mato one person leaves one entry","pkg":"mv_yleiset_mato","persons":1,"total":29,"pb":{"mode":"per_person","unit_price":29},"discount":4,"paid":25,"card_left":25,"product":1,"addon":0,"second":true},
{"label":"LEGACY mv_yleiset_mato remaining single entry","pkg":"mv_yleiset_mato","persons":2,"total":70,"pb":{"mode":"per_person","unit_price":27.5},"discount":2.5,"paid":25,"card_left":0,"product":1,"addon":0,"initial_balance":25},
{"label":"LEGACY mv_yleiset_mato Friday rejected","pkg":"mv_yleiset_mato","persons":2,"total":58,"pb":{"mode":"per_person","unit_price":29},"discount":0,"paid":0,"card_left":50,"product":1,"addon":0,"day":"friday","error":"gift_card_not_applicable"},
{"label":"LEGACY mv_yleiset_mato excluded Christmas date rejected","pkg":"mv_yleiset_mato","persons":2,"total":58,"pb":{"mode":"per_person","unit_price":29},"discount":0,"paid":0,"card_left":50,"product":1,"addon":0,"day":"christmas","error":"gift_card_not_applicable"},
{"label":"LEGACY mv_yleiset_mato other product rejected","pkg":"mv_yleiset_mato","persons":2,"total":58,"pb":{"mode":"per_person","unit_price":29},"discount":0,"paid":0,"card_left":50,"product":7,"addon":0,"error":"gift_card_not_applicable"},
{"label":"LEGACY xmas26_arkivuoro_2 decimal unit_price differs from line per person","pkg":"xmas26_arkivuoro_2","persons":2,"total":70,"pb":{"mode":"per_person","unit_price":27.5},"discount":5,"paid":50,"card_left":0,"product":1,"addon":0},
{"label":"LEGACY xmas26_arkivuoro_2 integer unit_price differs from line per person","pkg":"xmas26_arkivuoro_2","persons":2,"total":70,"pb":{"mode":"per_person","unit_price":27},"discount":4,"paid":50,"card_left":0,"product":2,"addon":0},
{"label":"LEGACY xmas26_arkivuoro_2 normal price","pkg":"xmas26_arkivuoro_2","persons":2,"total":58,"pb":{"mode":"per_person","unit_price":29},"discount":8,"paid":50,"card_left":0,"product":1,"addon":0},
{"label":"LEGACY xmas26_arkivuoro_2 premium price capped","pkg":"xmas26_arkivuoro_2","persons":2,"total":70,"pb":{"mode":"per_person","unit_price":35},"discount":8,"paid":50,"card_left":0,"product":5,"addon":0},
{"label":"LEGACY xmas26_arkivuoro_2 below card unit value","pkg":"xmas26_arkivuoro_2","persons":2,"total":56,"pb":{"mode":"per_person","unit_price":24},"discount":0,"paid":48,"card_left":2,"product":1,"addon":0},
{"label":"LEGACY xmas26_arkivuoro_2 missing unit_price fallback","pkg":"xmas26_arkivuoro_2","persons":2,"total":56,"pb":{"mode":"per_person"},"discount":6,"paid":50,"card_left":0,"product":1,"addon":0},
{"label":"LEGACY xmas26_arkivuoro_2 invalid unit_price fallback","pkg":"xmas26_arkivuoro_2","persons":2,"total":56,"pb":{"mode":"per_person","unit_price":"27x"},"discount":6,"paid":50,"card_left":0,"product":1,"addon":0},
{"label":"LEGACY xmas26_arkivuoro_2 one person leaves one entry","pkg":"xmas26_arkivuoro_2","persons":1,"total":29,"pb":{"mode":"per_person","unit_price":29},"discount":4,"paid":25,"card_left":25,"product":1,"addon":0,"second":true},
{"label":"LEGACY xmas26_arkivuoro_2 remaining single entry","pkg":"xmas26_arkivuoro_2","persons":2,"total":70,"pb":{"mode":"per_person","unit_price":27.5},"discount":2.5,"paid":25,"card_left":0,"product":1,"addon":0,"initial_balance":25},
{"label":"LEGACY xmas26_arkivuoro_2 Friday rejected","pkg":"xmas26_arkivuoro_2","persons":2,"total":58,"pb":{"mode":"per_person","unit_price":29},"discount":0,"paid":0,"card_left":50,"product":1,"addon":0,"day":"friday","error":"gift_card_not_applicable"},
{"label":"LEGACY xmas26_arkivuoro_2 excluded Christmas date rejected","pkg":"xmas26_arkivuoro_2","persons":2,"total":58,"pb":{"mode":"per_person","unit_price":29},"discount":0,"paid":0,"card_left":50,"product":1,"addon":0,"day":"christmas","error":"gift_card_not_applicable"},
{"label":"LEGACY xmas26_arkivuoro_2 other product rejected","pkg":"xmas26_arkivuoro_2","persons":2,"total":58,"pb":{"mode":"per_person","unit_price":29},"discount":0,"paid":0,"card_left":50,"product":7,"addon":0,"error":"gift_card_not_applicable"},
{"label":"LEGACY bf_jalkiloylyt_mato decimal base differs from line","pkg":"bf_jalkiloylyt_mato","persons":6,"total":220,"pb":{"mode":"fixed_plus_extra","base":160.5},"discount":30.5,"paid":130,"card_left":0,"product":26,"addon":0},
{"label":"LEGACY bf_jalkiloylyt_mato integer base differs from line","pkg":"bf_jalkiloylyt_mato","persons":6,"total":220,"pb":{"mode":"fixed_plus_extra","base":160},"discount":30,"paid":130,"card_left":0,"product":26,"addon":0},
{"label":"LEGACY bf_jalkiloylyt_mato base less quiet discount","pkg":"bf_jalkiloylyt_mato","persons":6,"total":220,"pb":{"mode":"fixed_plus_extra","base":160,"quiet":{"amount":10}},"discount":20,"paid":130,"card_left":0,"product":26,"addon":0},
{"label":"LEGACY bf_jalkiloylyt_mato normal price","pkg":"bf_jalkiloylyt_mato","persons":6,"total":180,"pb":{"mode":"fixed_plus_extra","base":180},"discount":50,"paid":130,"card_left":0,"product":26,"addon":0},
{"label":"LEGACY bf_jalkiloylyt_mato premium price capped","pkg":"bf_jalkiloylyt_mato","persons":6,"total":220,"pb":{"mode":"fixed_plus_extra","base":200},"discount":50,"paid":130,"card_left":0,"product":26,"addon":0},
{"label":"LEGACY bf_jalkiloylyt_mato missing base fallback","pkg":"bf_jalkiloylyt_mato","persons":6,"total":170,"pb":{"mode":"fixed_plus_extra"},"discount":40,"paid":130,"card_left":0,"product":26,"addon":0},
{"label":"LEGACY bf_jalkiloylyt_mato invalid base fallback","pkg":"bf_jalkiloylyt_mato","persons":6,"total":170,"pb":{"mode":"fixed_plus_extra","base":"bad"},"discount":40,"paid":130,"card_left":0,"product":26,"addon":0},
{"label":"LEGACY bf_jalkiloylyt_mato below card value","pkg":"bf_jalkiloylyt_mato","persons":6,"total":120,"pb":{"mode":"fixed_plus_extra","base":120},"discount":0,"paid":120,"card_left":10,"product":26,"addon":0},
{"label":"LEGACY bf_jalkiloylyt_mato Friday rejected","pkg":"bf_jalkiloylyt_mato","persons":6,"total":180,"pb":{"mode":"fixed_plus_extra","base":180},"discount":0,"paid":0,"card_left":130,"product":26,"addon":0,"day":"friday","error":"gift_card_not_applicable"},
{"label":"LEGACY bf_jalkiloylyt_mato excluded Christmas date rejected","pkg":"bf_jalkiloylyt_mato","persons":6,"total":180,"pb":{"mode":"fixed_plus_extra","base":180},"discount":0,"paid":0,"card_left":130,"product":26,"addon":0,"day":"christmas","error":"gift_card_not_applicable"},
{"label":"LEGACY bf_jalkiloylyt_mato other product rejected","pkg":"bf_jalkiloylyt_mato","persons":6,"total":180,"pb":{"mode":"fixed_plus_extra","base":180},"discount":0,"paid":0,"card_left":130,"product":1,"addon":0,"error":"gift_card_not_applicable"}
]
$cases$::jsonb;
begin
 insert into booking.settings(key,value) values ('gift_cards.redeem_enabled','true'::jsonb)
 on conflict(key) do update set value='true'::jsonb;
 insert into booking.customers(name,email,phone) values ('T430B Asiakas','t430b@example.test','0401234567') returning id into v_cust;
 select id into v_space from booking.resources where id=1;
 if v_space is null then select id into v_space from booking.resources order by id limit 1; end if;

 for c in select x from jsonb_array_elements(v_cases) x loop
   continue when v_phase='before' and c->>'label' not like 'LEGACY %';
   v_n:=v_n+1;
   begin
     select * into v_pk from booking.gift_card_packages where code=c->>'pkg';
     select d::date into v_day
       from generate_series(current_date+10,current_date+410,interval '1 day') d
      where case coalesce(c->>'day','normal')
              when 'friday' then extract(isodow from d)=5 and to_char(d,'MM-DD') not between '12-24' and '12-30'
              when 'christmas' then extract(isodow from d) between 1 and 4 and to_char(d,'MM-DD') between '12-24' and '12-30'
              else extract(isodow from d)=4 and to_char(d,'MM-DD') not between '12-24' and '12-30'
            end
      order by d limit 1;
     v_start:=(v_day+time '16:00') at time zone 'Europe/Helsinki';
     v_before:=(c->>'total')::numeric;
     insert into booking.orders(customer_id,status,payment_status,total_gross,source_channel,locale)
       values(v_cust,'pending','unpaid',v_before,'web','fi') returning id,public_token into v_o,v_tok;
     insert into booking.order_items(order_id,product_id,product_name,kind,quantity,unit_price_gross,line_total_gross,vat_rate,price_breakdown)
       values(v_o,(c->>'product')::bigint,'T430B','reservation',1,v_before,v_before,25.50,
              (c->'pb')||jsonb_build_object('persons',(c->>'persons')::int)) returning id into v_oi;
     insert into booking.reservations(order_id,order_item_id,product_id,space_id,starts_at,ends_at,persons,mode,status,hold_expires_at)
       values(v_o,v_oi,(c->>'product')::bigint,v_space,v_start,v_start+interval '2 hours',(c->>'persons')::int,'shared','pending',now()+interval '15 minutes')
       returning id into v_rid;
     if (c->>'addon')::numeric>0 then
       perform booking._attach_addons(v_rid,'[{"code":"turvenaamio_jalkakylpy","quantity":2}]'::jsonb);
     end if;
     v_before:=v_before+(c->>'addon')::numeric;

     v_code:='HHB430'||lpad(v_n::text,6,'0');
     insert into booking.gift_cards(code,issuer,kind,package_code,persons,initial_amount,balance,status,source,accounting_origin,vat_treatment,sale_vat_rate,balance_verified,valid_from,valid_to)
       values(v_code,'own','product',v_pk.code,v_pk.persons,v_pk.price,coalesce((c->>'initial_balance')::numeric,v_pk.price),
              'active','native','native','at_sale',25.50,true,current_date,current_date+1000)
       returning id into v_card;

     v_out:=booking.public_apply_gift_card(v_tok,v_code,null);
     select price_breakdown,coalesce(discount_amount,0) into v_meta,v_discount from booking.order_items where id=v_oi;
     select total_gross into v_total from booking.orders where id=v_o;
     select balance into v_balance from booking.gift_cards where id=v_card;

     if c ? 'error' then
       insert into t430b_r values(
         coalesce((v_out->>'ok')::boolean=false and v_out->>'code'=c->>'error'
           and v_total=v_before and v_discount=0 and v_balance=(c->>'card_left')::numeric
           and not (coalesce(v_meta,'{}'::jsonb) ?| array['gift_cover','gift_covers'])
           and not exists(select 1 from booking.order_items where order_id=v_o and kind='addon'),false),
         c->>'label'||' => '||coalesce(v_out::text,'null'));
     else
       insert into t430b_r values(
         coalesce((v_out->>'ok')::boolean
           and (v_out->>'amount')::numeric=(c->>'paid')::numeric
           and v_discount=(c->>'discount')::numeric
           and v_total=v_before-(c->>'discount')::numeric
           and v_balance=(c->>'card_left')::numeric
           and (v_out->>'remaining')::numeric=v_before-(c->>'discount')::numeric-(c->>'paid')::numeric
           and coalesce((select sum(oi.line_total_gross) from booking.order_items oi where oi.order_id=v_o and oi.kind='addon'),0)=(c->>'addon')::numeric,false),
         c->>'label'||format(' => ok=%s code=%s discount=%s total=%s paid=%s card=%s remaining=%s',
           v_out->>'ok',v_out->>'code',v_discount,v_total,v_out->>'amount',v_balance,v_out->>'remaining'));

       if c->>'pkg'='bf_jalkiloylyt_mato' then
         insert into t430b_r values(
           case when (c->>'discount')::numeric>0
                then coalesce((v_meta#>>'{gift_cover,base}')::numeric=case when c->>'label' like '%premium price capped' then 200 else (c->>'discount')::numeric+v_pk.price end,false)
                else not (coalesce(v_meta,'{}'::jsonb) ? 'gift_cover') end,
           c->>'label'||' recorded cover');
       else
         insert into t430b_r values(
           coalesce((v_meta#>>'{gift_covers,0,amount}')::numeric=(c->>'discount')::numeric
             and (v_meta#>>'{gift_covers,0,card_amount}')::numeric=
               case when c->>'pkg'='xmas26_peat_mask_2' then
                 (c->>'persons')::numeric * coalesce((c->>'expected_card_unit')::numeric,24.50)
               else (c->>'paid')::numeric end,false),
           c->>'label'||' recorded cover');
       end if;
     end if;

     if c ? 'second' then
       insert into booking.orders(customer_id,status,payment_status,total_gross,source_channel,locale)
         values(v_cust,'pending','unpaid',70,'web','fi') returning id,public_token into v_o,v_tok;
       insert into booking.order_items(order_id,product_id,product_name,kind,quantity,unit_price_gross,line_total_gross,vat_rate,price_breakdown)
         values(v_o,1,'T430B','reservation',1,70,70,25.50,'{"mode":"per_person","persons":2,"unit_price":27.50}'::jsonb)
         returning id into v_oi;
       insert into booking.reservations(order_id,order_item_id,product_id,space_id,starts_at,ends_at,persons,mode,status,hold_expires_at)
         values(v_o,v_oi,1,v_space,v_start,v_start+interval '2 hours',2,'shared','pending',now()+interval '15 minutes');
       v_out:=booking.public_apply_gift_card(v_tok,v_code,null);
       select balance into v_balance from booking.gift_cards where id=v_card;
       select total_gross into v_total from booking.orders where id=v_o;
       insert into t430b_r values(coalesce((v_out->>'ok')::boolean and (v_out->>'amount')::numeric=25
          and v_balance=0 and v_total=67.50 and (v_out->>'remaining')::numeric=42.50,false),
          c->>'label'||' second redemption => '||coalesce(v_out::text,'null'));
     end if;
   exception when others then
     insert into t430b_r values(false,c->>'label'||' ERROR '||sqlstate||': '||sqlerrm);
   end;
 end loop;

 raise exception 'TESTRESULT pass=% fail=% :: %',
   (select count(*) from t430b_r where ok),
   (select count(*) from t430b_r where not ok),
   coalesce((select string_agg(label, chr(10)) from t430b_r where not ok),'ALL OK');
end $t$;
