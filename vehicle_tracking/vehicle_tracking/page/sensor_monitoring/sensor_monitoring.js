frappe.pages['sensor-monitoring'].on_page_load = function (wrapper) {
    const METHOD_NAMES = 'vehicle_tracking.vehicle_tracking.page.sensor_monitoring.sensor_monitoring.get_sensor_names';
    const METHOD_DATA = 'vehicle_tracking.vehicle_tracking.page.sensor_monitoring.sensor_monitoring.get_sensor_data';
    const esc = (v) => frappe.utils.escape_html(v == null ? '' : String(v));

    const page = frappe.ui.make_app_page({
        parent: wrapper,
        title: __('Sensor Details'),
        single_column: true
    });
    const $main = $(page.main);   // scope all lookups to this page (ids repeat across pages)
    page.set_primary_action(__('Refresh'), () => get_results(), 'refresh');

    $(frappe.render_template('sensor_monitoring', {})).appendTo(page.main);

    const $vehicle = $main.find('#vehicle-select');
    const $sensors = $main.find('#sensor-container');
    const $button = $main.find('#get-sensor-result');
    const $result = $main.find('#sensor-result');
    const $updated = $main.find('#sensor-updated');

    load_vehicles();

    $vehicle.on('change', function () {
        $result.empty();
        $updated.text('');
        const vehicle = $(this).val();
        if (vehicle) load_sensors(vehicle);
        else { $sensors.empty(); $button.hide(); }
    });

    $button.on('click', () => get_results());

    // "Select all" and individual boxes share one handler.
    $sensors.on('change', 'input[type="checkbox"]', function () {
        if ($(this).is('#sensor-all')) {
            $sensors.find('.sensor-checkbox').prop('checked', $(this).prop('checked'));
        } else {
            const boxes = $sensors.find('.sensor-checkbox');
            $main.find('#sensor-all').prop('checked', boxes.length === boxes.filter(':checked').length);
        }
        $button.prop('disabled', selected_sensors().length === 0);
    });

    function selected_sensors() {
        return $sensors.find('.sensor-checkbox:checked').map(function () { return $(this).val(); }).get();
    }

    function load_vehicles() {
        frappe.call({
            method: 'frappe.client.get_list',
            args: { doctype: 'Vehicle', fields: ['name'], limit_page_length: 0 },
            callback: function (r) {
                $vehicle.empty().append(`<option value="">${__('-- Select Vehicle --')}</option>`);
                if (r.message && r.message.length) {
                    r.message.forEach(v => $vehicle.append(`<option value="${esc(v.name)}">${esc(v.name)}</option>`));
                } else {
                    $vehicle.append(`<option value="">${__('No Vehicles Found')}</option>`);
                }
            }
        });
    }

    function load_sensors(vehicle) {
        $sensors.html(`<span class="text-muted">${__('Loading sensors...')}</span>`);
        $button.hide();
        frappe.call({
            method: METHOD_NAMES,
            args: { vehicle: vehicle },
            callback: function (r) {
                if ($vehicle.val() !== vehicle) return;   // user switched vehicle meanwhile
                const sensors = r.message || [];
                $sensors.empty();
                if (!sensors.length) {
                    $sensors.html(`<p class="text-muted">${__('No sensors found for this vehicle.')}</p>`);
                    return;
                }
                $sensors.append(`<label><input type="checkbox" id="sensor-all"> <b>${__('Select all')}</b></label>`);
                sensors.forEach((name, i) => {
                    $sensors.append(`<label for="sensor_${i}">
                        <input type="checkbox" class="sensor-checkbox" id="sensor_${i}" value="${esc(name)}"> ${esc(name)}
                    </label>`);
                });
                $button.show().prop('disabled', true);
            },
            error: () => $sensors.empty()
        });
    }

    function get_results() {
        const vehicle = $vehicle.val();
        const sensors = selected_sensors();
        if (!vehicle || !sensors.length) {
            frappe.show_alert({ message: __('Select a vehicle and at least one sensor'), indicator: 'orange' });
            return;
        }
        $button.prop('disabled', true).text(__('Loading...'));
        frappe.call({
            method: METHOD_DATA,
            args: { vehicle: vehicle, sensors: sensors },
            callback: function (r) {
                render_results(r.message || []);
                $updated.text(`${__('Updated')} ${frappe.datetime.now_time()}`);
            }
        }).always(function () {
            $button.prop('disabled', selected_sensors().length === 0).text(__('Get Result'));
        });
    }

    function render_results(sensors) {
        if (!sensors.length) {
            $result.html(`<p class="text-muted">${__('No sensor data found.')}</p>`);
            return;
        }
        $result.html(`
            <table class="table table-bordered">
                <thead><tr><th>${__('Sensor Name')}</th><th>${__('Value')}</th></tr></thead>
                <tbody>
                    ${sensors.map(s => `<tr><td>${esc(s.sensor)}</td><td>${esc(s.value)}</td></tr>`).join('')}
                </tbody>
            </table>
        `);
    }
};
