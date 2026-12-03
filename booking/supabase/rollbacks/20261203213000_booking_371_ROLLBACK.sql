-- Rollback booking_371: poistaa 5 funktiota, triggerin ja arkistotaulun. HUOM: arkistotieto (message_archive) katoaa; viestit itse eivät muutu, ne näkyvät taas listassa.
drop function if exists booking.admin_update_staff(uuid, text);
drop function if exists booking.admin_staff_overview();
drop function if exists booking.admin_message_preview(text, text, text, text, text, text, text);
drop function if exists booking.admin_list_messages_ex(boolean);
drop function if exists booking.admin_archive_message(bigint, boolean);
drop trigger if exists messages_archived_guard on booking.messages;
drop function if exists booking._messages_archived_guard();
drop table if exists booking.message_archive;
notify pgrst, 'reload schema';
