from datetime import datetime

import frappe
import requests
from frappe import _
from frappe.utils import get_datetime

from vehicle_tracking.vehicle_tracking.apis.get_wialon_data import wialon_login

logger = frappe.logger("page", file_count=10)
logger.setLevel("INFO")

REQUEST_TIMEOUT = 30


def _epoch(value):
    """Unix timestamp for a stored trip/delivery time.

    These values are saved with datetime.now() (server-local, naive), so
    naive.timestamp() -- which also assumes server-local time -- is the exact inverse.
    """
    return int(get_datetime(value).timestamp())


def _epoch_from_client(value):
    """The page sends exact Unix seconds; fall back to ISO strings for older callers."""
    try:
        return int(float(value))
    except (TypeError, ValueError):
        return _epoch(value)


def _load_messages(base_url, sid, params):
    url = f"{base_url}?svc=messages/load_interval&params={frappe.as_json(params)}&sid={sid}"
    return requests.get(url, timeout=REQUEST_TIMEOUT).json()


@frappe.whitelist()
def get_route(trip=None, delivery=None, vehicle=None, start=None, end=None):
    """
    Unified API for fetching a vehicle route.
    - trip: route from the trip's start to its end (or now, if it has not ended)
    - delivery: route from the trip's start to that delivery's completion
    - vehicle + start + end: route for an arbitrary time window

    Returns [points, vehicle_name, driver_details, delivery_details].
    """
    try:
        if trip:
            trip_doc = frappe.get_doc("Delivery Trip", trip)
            if not trip_doc.custom_start_time:
                frappe.throw(_("Trip {0} has not been started yet.").format(trip))

            vehicle_doc = frappe.get_doc("Vehicle", trip_doc.vehicle)
            vehicle_id = vehicle_doc.custom_vehicle_id
            start_time = _epoch(trip_doc.custom_start_time)
            end_time = _epoch(trip_doc.custom_end_time or datetime.now())
            vehicle_name = trip_doc.vehicle
            driver_details = [vehicle_doc.custom_driver_name, vehicle_doc.custom_driver_number]

            delivery_details = []
            for d in trip_doc.delivery_stops:
                mobile = frappe.db.get_value("Customer", d.customer, "mobile_no")
                delivery_details.append([d.delivery_note, d.customer, mobile])

        elif vehicle and start and end:
            vehicle_doc = frappe.get_doc("Vehicle", vehicle)
            vehicle_id = vehicle_doc.custom_vehicle_id
            start_time = _epoch_from_client(start)
            end_time = _epoch_from_client(end)
            vehicle_name = vehicle
            driver_details = [vehicle_doc.custom_driver_name, vehicle_doc.custom_driver_number]
            delivery_details = []

        elif delivery:
            delivery_note_doc = frappe.get_doc("Delivery Note", delivery)
            if not delivery_note_doc.custom_vehicle_assigned:
                frappe.throw(_("Delivery Note {0} has no vehicle assigned.").format(delivery))

            trip_name = frappe.db.get_value("Delivery Stop", {"delivery_note": delivery}, "parent")
            if not trip_name:
                frappe.throw(_("Delivery Note {0} is not part of any Delivery Trip.").format(delivery))

            trip_doc = frappe.get_doc("Delivery Trip", trip_name)
            if not trip_doc.custom_start_time:
                frappe.throw(_("Trip {0} has not been started yet.").format(trip_name))

            vehicle_doc = frappe.get_doc("Vehicle", delivery_note_doc.custom_vehicle_assigned)
            mobile = frappe.db.get_value("Customer", delivery_note_doc.customer, "mobile_no")

            vehicle_id = vehicle_doc.custom_vehicle_id
            start_time = _epoch(trip_doc.custom_start_time)
            end_time = _epoch(delivery_note_doc.custom_delivery_complete_time or datetime.now())
            vehicle_name = trip_doc.vehicle
            driver_details = [vehicle_doc.custom_driver_name, vehicle_doc.custom_driver_number]
            delivery_details = [[trip_name, delivery_note_doc.customer, mobile]]

        else:
            frappe.throw(_("Provide a trip, a delivery note, or a vehicle with a start and end time."))

        if start_time > end_time:
            frappe.throw(_("The start time must be before the end time."))

        settings = frappe.get_single("Vehicle Tracking Settings")
        sid = settings.wialon_session_id
        base_url = settings.wialon_base_url

        all_points = []
        interval_start = start_time

        while interval_start <= end_time:
            params = {
                "itemId": vehicle_id,
                "timeFrom": interval_start,
                "timeTo": end_time,
                "flags": 1,
                "flagsMask": 65281,
                "loadCount": 10000,
            }

            data = _load_messages(base_url, sid, params)

            if isinstance(data, dict) and data.get("error") == 1:
                logger.info("Invalid Session Id..Relogging again")
                wialon_login()
                settings = frappe.get_single("Vehicle Tracking Settings")
                sid = settings.wialon_session_id
                data = _load_messages(base_url, sid, params)

            messages = data.get("messages", []) if isinstance(data, dict) else []
            if not messages:
                break

            # Some messages (e.g. events) carry no position; skip them.
            all_points.extend((m["pos"]["y"], m["pos"]["x"]) for m in messages if m.get("pos"))

            last_time = messages[-1]["t"]
            if last_time >= end_time:
                break
            interval_start = last_time + 1

        return all_points, vehicle_name, driver_details, delivery_details

    except frappe.ValidationError:
        raise  # show the user the specific message above
    except Exception as e:
        frappe.log_error(frappe.get_traceback(), f"Error fetching route: {e}")
        frappe.throw(_("Could not load the route. Please try again."))


@frappe.whitelist()
def get_address(lon, lat):
    settings = frappe.get_single("Vehicle Tracking Settings")
    GIS_BASE_URL = "https://geocode-maps.wialon.com/hst-api.wialon.com/gis_geocode"

    coords = [{"lon": float(lon), "lat": float(lat)}]
    try:
        url = f"{GIS_BASE_URL}?coords={frappe.as_json(coords)}&flags=1255211008&gis_sid={settings.wialon_gis_id}"
        return requests.post(url, timeout=REQUEST_TIMEOUT).json()
    except Exception as e:
        logger.error(f"Error in get location function : {e}")
        return None
