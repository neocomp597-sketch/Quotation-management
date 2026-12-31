import React, { useEffect, useState } from 'react';
import SearchableSelect from './SearchableSelect';
import { csmService } from '../services/api';

/**
 * Assign Engineer on the raise-ticket forms (client, 2026-12-31): the active engineers of the branch the
 * ticket is raised in. `value` is the chosen engineer ({ _id, name }) or null; it is cleared when the
 * branch changes to one they are not in. The form assigns the ticket once it is raised.
 */
const AssignEngineerField = ({ branchId, value, onChange, labelClass }) => {
    const [loaded, setLoaded] = useState({ branchId: null, engineers: [], failed: false });

    useEffect(() => {
        if (!branchId) return undefined;
        let current = true;
        csmService.getEngineers(undefined, { branchId })
            .then(({ data }) => {
                if (!current) return;
                const engineers = (Array.isArray(data) ? data : [])
                    .filter((engineer) => (engineer.status || 'Active') === 'Active')
                    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
                setLoaded({ branchId, engineers, failed: false });
                onChange((chosen) => (chosen && engineers.some((engineer) => engineer._id === chosen._id) ? chosen : null));
            })
            .catch(() => { if (current) setLoaded({ branchId, engineers: [], failed: true }); });
        return () => { current = false; };
    }, [branchId, onChange]);

    const ready = loaded.branchId === branchId;
    const engineers = ready ? loaded.engineers : [];
    return (
        <div>
            <label className={labelClass}>Assign Engineer</label>
            <SearchableSelect
                options={engineers.map((engineer) => ({
                    value: engineer._id,
                    id: engineer._id,
                    label: [engineer.name, engineer.employeeId?.employeeId || engineer.employeeId?.externalEmployeeCode, engineer.employeeId?.designation].filter(Boolean).join(' · ')
                }))}
                value={value?._id || ''}
                onChange={(id) => onChange(engineers.find((engineer) => engineer._id === id) || null)}
                placeholder="Unassigned"
                noResultsText={!ready ? 'Loading...' : loaded.failed ? 'Could not load the engineers' : 'No engineer found in this branch'}
                wrapText
            />
        </div>
    );
};

export default AssignEngineerField;
