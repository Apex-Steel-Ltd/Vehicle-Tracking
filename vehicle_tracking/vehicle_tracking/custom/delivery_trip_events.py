import frappe


def validate(doc, method):
    """
    Prevent users from manually changing custom_trip_status on the Delivery Trip form.
    This field should only be updated via the Trip Management page.
    """
    if doc.is_new():
        # Allow new docs to be saved with the default "Scheduled" status
        return

    # Fetch the value currently stored in the database (before this save)
    db_status = frappe.db.get_value("Delivery Trip", doc.name, "custom_trip_status")

    if db_status is None:
        # Record doesn't exist yet in DB (race condition guard)
        return

    if doc.custom_trip_status != db_status:
        frappe.throw(
            f'Trip Status cannot be changed manually. '
            f'Please use the <a href="/app/trip-management" target="_blank"><b>Trip Management</b></a> page to update the trip status.',
            title="Action Not Allowed"
        )
