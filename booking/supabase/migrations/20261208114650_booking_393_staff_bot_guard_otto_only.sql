CREATE OR REPLACE FUNCTION public.shift_offer_staff_bot_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if new.id = '2975633f-c53f-48d6-8a38-41cae0be5a83'::uuid
     or lower(btrim(coalesce(new.name, ''))) = 'otto' then
    new.bot_channel := true;
  end if;
  if new.bot_channel then
    new.whatsapp_enabled := false;
  end if;
  return new;
end $function$;
