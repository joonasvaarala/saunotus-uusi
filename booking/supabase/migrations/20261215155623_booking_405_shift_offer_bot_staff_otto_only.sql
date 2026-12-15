CREATE OR REPLACE FUNCTION public.shift_offer_is_bot_staff(p_staff uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  -- 15.12.2026 Joonas: suojaus poistettu Joonakselta (WhatsApp-tarjoukset), Oton suojaus jaa.
  select exists (
    select 1 from public.staff s
     where s.id = p_staff
       and (
         s.bot_channel
         or s.id = '2975633f-c53f-48d6-8a38-41cae0be5a83'::uuid
         or lower(btrim(s.name)) = 'otto'
       )
  )
$function$;