import time
import frappe
import requests
from vehicle_tracking.vehicle_tracking.apis.common_utils import login, update_session_id

def create_and_update_sessions():
    existing = frappe.get_all("Sessions Management", filters={"session_name": "Vehicle Monitoring"}, limit_page_length=1)

    if not existing:
        new_doc = frappe.get_doc({
            "doctype": "Sessions Management",
            "session_name": "Vehicle Monitoring"
        })
        new_doc.insert(ignore_permissions=True)
        new_doc.save()


def get_vehicle_ids():

    # vehicle_id_list = frappe.get_all("Vehicle", pluck="custom_vehicle_id")
    vehicle_id_list = frappe.get_all("Vehicle", filters={"custom_vehicle_status": "Available"}, pluck="custom_vehicle_id",limit_page_length=0)
    return vehicle_id_list

def get_location(coords):
    """Reverse-geocode a list of {"lon", "lat"} dicts. Returns [] on failure."""
    if not coords:
        return []

    doc = frappe.get_doc("Sessions Management", "Vehicle Monitoring")
    GIS_BASE_URL = "https://geocode-maps.wialon.com/hst-api.wialon.com/gis_geocode"

    try:
        url = f"{GIS_BASE_URL}?coords={frappe.as_json(coords)}&flags=1255211008&gis_sid={doc.geolocation_id}"
        result = requests.post(url, timeout=20)
        data = result.json()
        return data if isinstance(data, list) else []
    except Exception as e:
        frappe.log_error(frappe.get_traceback(), f"Error in get location function : {e}")
        return []


def _search_units(sid, params):
    url = f"https://hst-api.wialon.com/wialon/ajax.html?svc=core/search_items&params={frappe.as_json(params)}&sid={sid}"
    return requests.post(url, timeout=20).json()


def _get_trips_by_vehicle(vehicle_names):
    """Active trips (with their stops) for all given vehicles, in a few queries."""
    if not vehicle_names:
        return {}

    trips = frappe.get_all(
        "Delivery Trip",
        filters=[
            ["vehicle", "in", vehicle_names],
            ["custom_trip_status", "in", ["Scheduled", "In-Transit"]],
        ],
        fields=["name", "custom_trip_status", "vehicle"],
        limit_page_length=0,
    )
    if not trips:
        return {}

    stops = frappe.get_all(
        "Delivery Stop",
        filters={"parent": ["in", [t["name"] for t in trips]]},
        fields=["parent", "delivery_note", "customer", "custom_location"],
        order_by="idx asc",
        parent_doctype="Delivery Trip",
        limit_page_length=0,
    )

    notes = {}
    note_names = list({s["delivery_note"] for s in stops if s.get("delivery_note")})
    if note_names:
        notes = {
            n["name"]: n
            for n in frappe.get_all(
                "Delivery Note",
                filters={"name": ["in", note_names]},
                fields=["name", "custom_site_contact_person_number", "total_net_weight"],
                limit_page_length=0,
            )
        }

    stops_by_trip = {}
    for s in stops:
        note = notes.get(s.get("delivery_note"), {})
        stops_by_trip.setdefault(s["parent"], []).append({
            "name": s.get("delivery_note"),
            "customer": s.get("customer"),
            "location": s.get("custom_location"),
            "contact_no": note.get("custom_site_contact_person_number"),
            "weight": note.get("total_net_weight"),
        })

    trips_by_vehicle = {}
    for t in trips:
        t["delivery_stops"] = stops_by_trip.get(t["name"], [])
        trips_by_vehicle.setdefault(t["vehicle"], []).append(t)
    return trips_by_vehicle


@frappe.whitelist()
def get_vehicle_positions():
    try:
        create_and_update_sessions()
        doc = frappe.get_doc("Sessions Management", "Vehicle Monitoring")
        sid = doc.session_id
        gis_id = doc.geolocation_id

        if sid is None or gis_id is None:
            sid, gis_id = login()
            update_session_id("Vehicle Monitoring", sid, gis_id)

        vid_list = get_vehicle_ids()
        if not vid_list:
            return []

        params = {
            "spec": {
                "itemsType": "avl_unit",
                "propName": "sys_id",
                "propValueMask": ",".join(str(i) for i in vid_list),
                "sortType": "sys_name",
            },
            "force": 1,
            "flags": 2098177,
            "from": 0,
            "to": 0,
        }

        data = _search_units(sid, params)

        if isinstance(data, dict) and data.get("error") == 1:  # session expired
            sid, gis_id = login()
            update_session_id("Vehicle Monitoring", sid, gis_id)
            data = _search_units(sid, params)

        # Units that have never reported a position have no "pos"; skip them
        # instead of failing the whole request.
        items = [i for i in (data.get("items") or []) if i.get("pos")] if isinstance(data, dict) else []
        if not items:
            return []

        addresses = get_location([{"lon": i["pos"]["x"], "lat": i["pos"]["y"]} for i in items])
        trips_by_vehicle = _get_trips_by_vehicle([i["nm"] for i in items])

        vehicles = {
            v["name"]: v
            for v in frappe.get_all(
                "Vehicle",
                filters={"name": ["in", [i["nm"] for i in items]]},
                fields=["name", "custom_driver_name", "custom_driver_number"],
                limit_page_length=0,
            )
        }

        vehicle_data = []
        for idx, i in enumerate(items):
            veh = vehicles.get(i["nm"], {})
            vehicle_data.append({
                "id": i["id"],
                "name": i["nm"],
                "lat": i["pos"]["y"],
                "lon": i["pos"]["x"],
                "speed": i["pos"].get("s"),
                "direction": i["pos"].get("c"),
                "conn": "Active" if i.get("netconn") == 1 else "Not Active",  # 1-Active, 0-Not Active
                "location": addresses[idx] if idx < len(addresses) else "",
                "trips": trips_by_vehicle.get(i["nm"], []),
                "driver_name": veh.get("custom_driver_name"),
                "driver_number": veh.get("custom_driver_number"),
            })

        return vehicle_data

    except Exception as e:
        frappe.log_error(frappe.get_traceback(), f"Error in Get Vehicle Positions Function - Vehicle Monitoring: {e}")
        # Return nothing (not []) so the page keeps the last known positions
        # and shows an "update failed" status instead of clearing the map.
        return None
