-- booking_391 rollback (vain jos yhtään xmas26-korttia ei ole myyty)
do $r$ begin
  if exists (select 1 from booking.gift_cards where package_code like 'xmas26\_%') then raise exception 'booking_391 rollback: kortteja on myyty'; end if;
  delete from booking.site_text_versions where text_id in (select id from booking.site_texts where source_table='booking.gift_card_packages' and source_pk like 'xmas26\_%');
  delete from booking.site_texts where source_table='booking.gift_card_packages' and source_pk like 'xmas26\_%';
  delete from booking.gift_card_packages where code like 'xmas26\_%';
end $r$;
