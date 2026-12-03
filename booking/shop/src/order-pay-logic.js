// UX-vaihe 3 / osa 11 (#81): maksunapin sanavalinta tilaussivulla. Vain teksti: maksun aloitus, maksutavat ja paluu ovat ennallaan (online-pay-ui.js, mobilepay-ui.js).
// "Maksamaton osa" on totta vain, kun tilauksesta on jo maksettu osa; muuten kyse on koko tilauksen maksusta ("Jatka maksamaan").
export function payButtonKey(order, unpaid) {
  const paid = Number(order?.paid);
  const due = Number(unpaid);
  return Number.isFinite(paid) && Number.isFinite(due) && paid > 0.004 && due > 0.004 ? 'payRest' : 'payAll';
}
