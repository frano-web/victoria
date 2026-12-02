-- Uruchom PO update_4.sql. Pozwala dodać wydarzenie z jedną godziną albo bez godziny.
alter table events add column has_time boolean not null default true;
