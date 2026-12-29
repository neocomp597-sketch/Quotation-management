import React, { useState, useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { payrollService, importService, branchService, territoryService, authService, invalidateApiCache, serialTransferService } from '../services/api';
import { toast } from 'react-toastify';
import Modal from '../components/Modal';
import ImportWizard from '../components/import/ImportWizard';
import SearchableSelect from '../components/SearchableSelect';
import EmployeeAssets from '../components/EmployeeAssets';
import { formatDate } from '../utils/helpers';
import * as XLSX from 'xlsx';
import { 
    MdPeople, MdAdd, MdSearch, MdEdit, MdDelete, 
    MdSave, MdAccountBalance, MdAssignment, MdUploadFile, MdDownload, MdBusiness, MdAccountTree, MdArrowBack, MdSettings,
    MdPhotoCamera, MdContactPhone, MdCheck, MdFormatListBulleted, MdGridView, MdLocationOn, MdHelpOutline, MdClose
} from 'react-icons/md';
import DateInput from '../components/DateInput';
import usePermission from '../hooks/usePermission';
import { useAuth } from '../context/AuthContext';
import BranchChips from '../components/BranchChips';

const PayrollEmployees = ({ isCreatePage, isEditPage }) => {
    const navigate = useNavigate();
    const { id: routeId } = useParams();
    const { can, isAdmin, isSuperAdmin, activeBranchId, user } = useAuth();
    // The branches the list shows, chosen with the branch buttons as in Serial No Transfer (client,
    // 2026-12-06): one or several of the user's own branches, kept in this browser tab until the
    // working branch is changed. Only the working branch: the list as before (no ?branchIds).
    const viewStorageKey = `employees:viewBranches:${user?._id || user?.id || ''}`;
    const [viewBranchIds, setViewBranchIds] = useState(() => {
        try {
            const stored = JSON.parse(sessionStorage.getItem(viewStorageKey) || 'null');
            if (stored && stored.workingBranchId === String(activeBranchId || '') && Array.isArray(stored.ids) && stored.ids.length) return stored.ids.map(String);
        } catch { /* nothing kept */ }
        return activeBranchId ? [String(activeBranchId)] : [];
    });
    const changeViewBranches = (ids) => {
        setViewBranchIds(ids);
        try { sessionStorage.setItem(viewStorageKey, JSON.stringify({ workingBranchId: String(activeBranchId || ''), ids })); } catch { /* not kept */ }
    };
    const keepAllowedViewBranches = (branchList) => {
        const allowed = new Set(branchList.map((branch) => String(branch?._id || branch)));
        const kept = viewBranchIds.filter((id) => allowed.has(id));
        if (kept.length !== viewBranchIds.length) changeViewBranches(kept.length ? kept : (activeBranchId ? [String(activeBranchId)] : []));
    };
    const showsOtherBranches = viewBranchIds.length > 1 || (viewBranchIds.length === 1 && viewBranchIds[0] !== String(activeBranchId || ''));
    const viewBranchParam = showsOtherBranches ? viewBranchIds.join(',') : '';
    const { canCreate, canModify, canDelete } = usePermission('payroll_employees');
    // Branch Transfer (Edit Employee): the branches this user may use, and the one picked.
    // Same rule as editing an employee on the server: administrators only.
    const canTransferBranch = (isAdmin || isSuperAdmin) && canModify;
    // Salary structure is payroll: administrators only, as on the server
    const canSetSalary = (isAdmin || isSuperAdmin) && canModify;
    const [transferBranchOptions, setTransferBranchOptions] = useState([]);
    const [transferBranchId, setTransferBranchId] = useState('');
    const [transferringBranch, setTransferringBranch] = useState(false);
    // Bumped after a Branch Transfer, which moves the employee's assets too: Assign Asset reloads them
    const [assetsReloadKey, setAssetsReloadKey] = useState(0);
    const [employees, setEmployees] = useState([]);
    const [allEmployees, setAllEmployees] = useState([]);
    const [branches, setBranches] = useState([]);
    const [territories, setTerritories] = useState([]);
    const [search, setSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const [branchFilter, setBranchFilter] = useState('');
    const [loading, setLoading] = useState(true);
    const [departments, setDepartments] = useState([]);
    const [designations, setDesignations] = useState([]);
    const [viewMode, setViewMode] = useState('list'); // 'list' | 'card'

    // Modal state
    const [isModalOpen, setIsModalOpen] = useState(false);
    const [isImportModalOpen, setIsImportModalOpen] = useState(false);
    const [showSaveConfirmModal, setShowSaveConfirmModal] = useState(false);
    // Assign Asset on a new employee: the chosen company assets, assigned right after the save.
    const [pendingAssets, setPendingAssets] = useState([]);
    const [isSaving, setIsSaving] = useState(false);
    const [modalMode, setModalMode] = useState('add'); // 'add' | 'edit' | 'structure'
    const [selectedEmp, setSelectedEmp] = useState(null);

    // Helper for DOB -> 18 Years age calculation
    const calculateMinJoiningDate = (dobStr) => {
        if (!dobStr) return '';
        const dob = new Date(dobStr);
        if (isNaN(dob.getTime())) return '';
        const minDate = new Date(dob.getFullYear() + 18, dob.getMonth(), dob.getDate());
        return minDate.toISOString().substring(0, 10);
    };

    // Form states
    const [basicForm, setBasicForm] = useState({
        branchId: '', assignedBranches: [], assignedTerritories: [], employeeId: '', externalEmployeeCode: '', gender: 'Male', name: '', email: '', mobile: '', reportingTo: '', secondaryReportingTo: '', dob: '', joiningDate: '', lastWorkingDate: '', department: '', designation: '', workerType: 'PERMANENT WORKER', employeeType: 'ONSITE', status: 'Active',
        photo: '', familyDetails: [],
        pan: '', aadhaar: '', uan: '', pfNumber: '', esiNumber: '',
        bankName: '', accountNumber: '', ifscCode: ''
    });

    const handlePhotoUpload = (e) => {
        const file = e.target.files?.[0];
        if (file) {
            if (file.size > 5 * 1024 * 1024) {
                toast.error('Image size should be less than 5MB');
                return;
            }
            const reader = new FileReader();
            reader.onloadend = () => {
                setBasicForm(prev => ({ ...prev, photo: reader.result }));
            };
            reader.readAsDataURL(file);
        }
    };

    const handleRemovePhoto = () => {
        setBasicForm(prev => ({ ...prev, photo: '' }));
    };

    // Collapsible states for Family Information section & cards
    const [isFamilySectionOpen, setIsFamilySectionOpen] = useState(true);
    const [openFamilyCards, setOpenFamilyCards] = useState({});

    const toggleFamilyCard = (index) => {
        setOpenFamilyCards(prev => {
            const isCurrentlyOpen = prev[index] !== undefined 
                ? prev[index] 
                : !(basicForm.familyDetails?.[index]?.name);
            return {
                ...prev,
                [index]: !isCurrentlyOpen
            };
        });
    };

    const handleAddFamilyMember = () => {
        setBasicForm(prev => {
            const newDetails = [
                ...(prev.familyDetails || []),
                { relation: 'Father', name: '', contactNumber: '', aadhaarNumber: '', panNumber: '', email: '', dob: '', gender: 'Male', isEmergencyContact: false }
            ];
            const newIdx = newDetails.length - 1;
            setOpenFamilyCards(cardPrev => ({ ...cardPrev, [newIdx]: true }));
            return { ...prev, familyDetails: newDetails };
        });
    };

    const handleUpdateFamilyMember = (index, field, value) => {
        setBasicForm(prev => {
            const updated = [...(prev.familyDetails || [])];
            let val = value;
            if (field === 'contactNumber') {
                val = value.replace(/\D/g, '').slice(0, 10);
            } else if (field === 'aadhaarNumber') {
                val = value.replace(/\D/g, '').slice(0, 12);
            } else if (field === 'panNumber') {
                val = value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
            }
            updated[index] = { ...updated[index], [field]: val };
            return { ...prev, familyDetails: updated };
        });
    };

    const handleRemoveFamilyMember = (index) => {
        setBasicForm(prev => ({
            ...prev,
            familyDetails: (prev.familyDetails || []).filter((_, i) => i !== index)
        }));
    };

    const [structureForm, setStructureForm] = useState({
        basic: 0, hra: 0, da: 0, specialAllowance: 0, bonus: 0, incentive: 0, reimbursement: 0,
        pf: 0, esi: 0, pt: 0, tds: 0, loan: 0, advance: 0, otherDeduction: 0
    });

    const [seqModalOpen, setSeqModalOpen] = useState(false);
    const [customSeqValue, setCustomSeqValue] = useState(5001);
    const [savingSeq, setSavingSeq] = useState(false);

    const fetchEmployees = async () => {
        try {
            setLoading(true);
            const params = {};
            if (statusFilter) params.status = statusFilter;
            if (branchFilter) params.branchId = branchFilter;
            if (viewBranchParam) params.branchIds = viewBranchParam;
            if (search) params.search = search;
            
            // The list shows photos and fills the edit form (which saves the photo back), so it
            // asks for them; the all-branches list only feeds the Reporting To options.
            const [res, allRes] = await Promise.all([
                payrollService.getEmployees({ ...params, withPhotos: true }),
                payrollService.getEmployees({ allBranches: true })
            ]);
            setEmployees(res.data || []);
            setAllEmployees(allRes.data || []);
        } catch (error) {
            console.error('Failed to load employee list', error);
            toast.error(error.response?.data?.message || 'Failed to load employee list');
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchEmployees();
    }, [statusFilter, branchFilter, search, viewBranchParam]);

    const fetchMasters = async () => {
        try {
            const [deptRes, desRes, branchRes, territoryRes] = await Promise.all([
                payrollService.getDepartments(),
                payrollService.getDesignations(),
                branchService.getAll(),
                territoryService.getAll()
            ]);
            setDepartments(deptRes.data || []);
            setDesignations(desRes.data || []);
            setBranches(branchRes.data || []);
            setTerritories(territoryRes.data || []);
        } catch (error) {
            console.error('Failed to load department, designation, branch, or territory masters', error);
        }
    };

    useEffect(() => {
        fetchMasters();
    }, []);

    const handleAssignedTerritoryToggle = (territoryId) => {
        setBasicForm(prev => {
            const current = Array.isArray(prev.assignedTerritories) ? prev.assignedTerritories : [];
            const exists = current.includes(territoryId);
            const updated = exists
                ? current.filter(id => id !== territoryId)
                : [...current, territoryId];
            return { ...prev, assignedTerritories: updated };
        });
    };

    const handleAssignedBranchToggle = async (branchId) => {
        let updatedPrimary = '';
        setBasicForm(prev => {
            const current = Array.isArray(prev.assignedBranches) ? prev.assignedBranches : [];
            const exists = current.includes(branchId);
            const assignedBranches = exists
                ? current.filter(id => id !== branchId)
                : [...current, branchId];
            const primaryBranch = assignedBranches.includes(prev.branchId)
                ? prev.branchId
                : (assignedBranches[0] || '');
            updatedPrimary = primaryBranch;
            return { ...prev, assignedBranches, branchId: primaryBranch };
        });

        if (modalMode === 'add' && updatedPrimary) {
            try {
                const res = await branchService.getNextEmployeeId(updatedPrimary);
                if (res.data?.employeeId) {
                    setBasicForm(prev => ({ ...prev, employeeId: res.data.employeeId }));
                }
            } catch (err) {
                console.error('Failed to fetch next Employee ID', err);
            }
        }
    };
    const handleOpenSeqModal = () => {
        if (!basicForm.branchId) {
            toast.warn('Please select a branch first');
            return;
        }
        const selectedBranch = branches.find(b => b._id === basicForm.branchId);
        setCustomSeqValue(selectedBranch?.startEmployeeSeq || 5001);
        setSeqModalOpen(true);
    };

    const handleSaveSeq = async (e) => {
        if (e) e.preventDefault();
        const parsed = parseInt(customSeqValue, 10);
        if (isNaN(parsed) || parsed < 1) {
            toast.error('Please enter a valid positive sequence number');
            return;
        }
        try {
            setSavingSeq(true);
            await branchService.update(basicForm.branchId, { startEmployeeSeq: parsed });
            toast.success(`Sequence number for branch updated to start at ${parsed}!`);
            const res = await branchService.getNextEmployeeId(basicForm.branchId);
            setBasicForm(prev => ({ ...prev, employeeId: res.data?.employeeId || '' }));
            setSeqModalOpen(false);
            fetchMasters();
        } catch (err) {
            console.error('Failed to update sequence', err);
            toast.error(err.response?.data?.message || 'Failed to update starting sequence');
        } finally {
            setSavingSeq(false);
        }
    };

    useEffect(() => {
        if (isCreatePage) {
            setSelectedEmp(null);
            setBasicForm({
                branchId: '', assignedBranches: [], assignedTerritories: [], employeeId: '', externalEmployeeCode: '', gender: 'Male', name: '', email: '', mobile: '', reportingTo: '', secondaryReportingTo: '', dob: '', joiningDate: new Date().toISOString().substring(0, 10), lastWorkingDate: '',
                department: '', designation: '', workerType: 'PERMANENT WORKER', employeeType: 'ONSITE', status: 'Active',
                photo: '', familyDetails: [],
                pan: '', aadhaar: '', uan: '', pfNumber: '', esiNumber: '',
                bankName: '', accountNumber: '', ifscCode: ''
            });
            setModalMode('add');
            setPendingAssets([]);
            setIsModalOpen(true);
        } else if (isEditPage && routeId) {
            setIsModalOpen(true);
            setModalMode('edit');
            const populateForm = (emp) => {
                setSelectedEmp(emp);
                setBasicForm({
                    branchId: emp.branchId?._id || emp.branchId || '',
                    assignedBranches: Array.isArray(emp.assignedBranches) && emp.assignedBranches.length
                        ? emp.assignedBranches.map(branch => branch._id || branch).filter(Boolean)
                        : (emp.branchId ? [emp.branchId._id || emp.branchId] : []),
                    assignedTerritories: Array.isArray(emp.assignedTerritories)
                        ? emp.assignedTerritories.map(t => t._id || t).filter(Boolean)
                        : [],
                    employeeId: emp.employeeId || '',
                    externalEmployeeCode: emp.externalEmployeeCode || '',
                    gender: emp.gender || 'Male',
                    name: emp.name || '',
                    email: emp.email || '',
                    mobile: emp.mobile || '',
                    reportingTo: emp.reportingTo?._id || emp.reportingTo || '',
                    secondaryReportingTo: emp.secondaryReportingTo?._id || emp.secondaryReportingTo || '',
                    dob: emp.dob ? new Date(emp.dob).toISOString().substring(0, 10) : '',
                    joiningDate: emp.joiningDate ? new Date(emp.joiningDate).toISOString().substring(0, 10) : '',
                    lastWorkingDate: emp.lastWorkingDate ? new Date(emp.lastWorkingDate).toISOString().substring(0, 10) : '',
                    department: emp.department || '',
                    designation: emp.designation || '',
                    workerType: emp.workerType || 'PERMANENT WORKER',
                    employeeType: emp.employeeType || 'ONSITE',
                    status: emp.status || 'Active',
                    photo: emp.photo || '',
                    familyDetails: Array.isArray(emp.familyDetails) ? emp.familyDetails : [],
                    pan: emp.pan || '',
                    aadhaar: emp.aadhaar || '',
                    uan: emp.uan || '',
                    pfNumber: emp.pfNumber || '',
                    esiNumber: emp.esiNumber || '',
                    bankName: emp.bankName || '',
                    accountNumber: emp.accountNumber || '',
                    ifscCode: emp.ifscCode || ''
                });
            };
            const found = employees.find(e => e._id === routeId);
            if (found) {
                populateForm(found);
            } else {
                payrollService.getEmployees({ limit: 1000, allBranches: true, withPhotos: true }).then(res => {
                    const list = res.data || [];
                    const item = list.find(e => e._id === routeId);
                    if (item) populateForm(item);
                }).catch(err => console.error("Failed to load employee", err));
            }
        }
    }, [isCreatePage, isEditPage, routeId, employees]);

    // Destination branches for Branch Transfer: only the branches this user may work in.
    useEffect(() => {
        if (!isEditPage || !canTransferBranch) return;
        let cancelled = false;
        authService.getBranchOptions()
            .then((res) => { if (!cancelled) setTransferBranchOptions(res.data?.branches || []); })
            .catch((err) => console.error('Failed to load branches for transfer', err));
        return () => { cancelled = true; };
    }, [isEditPage, canTransferBranch]);

    useEffect(() => { setTransferBranchId(''); }, [routeId]);

    const handleTransferBranch = async () => {
        if (!selectedEmp?._id) return;
        const target = transferBranchOptions.find((b) => String(b._id) === String(transferBranchId));
        if (!target) {
            toast.warn('Choose the branch to transfer this employee to.');
            return;
        }
        const confirmed = window.confirm(
            `Transfer ${selectedEmp.name} to ${target.name}?\n\n`
            + 'The employee keeps the same Employee ID, and their login moves to the new branch. '
            + `Every asset they hold moves to ${target.name} with them, whichever branch it is in now. `
            + 'Attendance, payroll, tickets and visits already saved stay with the branch they were saved in.\n\n'
            + 'The transfer is saved on its own: save any other changes on this form first.'
        );
        if (!confirmed) return;
        try {
            setTransferringBranch(true);
            const res = await payrollService.transferEmployeeBranch(selectedEmp._id, target._id);
            const emp = res.data?.employee;
            invalidateApiCache('/payroll');
            invalidateApiCache('/users');
            invalidateApiCache('/serial-transfers');
            invalidateApiCache('/customers');
            // The employee moved, but their assets could not: a warning that says why and what to do
            const notify = res.data?.assets?.error ? (text) => toast.warn(text, { autoClose: 10000 }) : toast.success;
            setAssetsReloadKey((key) => key + 1);
            setTransferBranchId('');
            const stillHere = !activeBranchId || (emp?.assignedBranches || []).some((b) => String(b?._id || b) === String(activeBranchId));
            if (emp && stillHere) {
                setSelectedEmp(emp);
                setBasicForm((prev) => ({
                    ...prev,
                    branchId: emp.branchId?._id || emp.branchId || '',
                    assignedBranches: (emp.assignedBranches || []).map((b) => b?._id || b).filter(Boolean)
                }));
                notify(res.data?.message || `Transferred to ${target.name}.`);
                fetchEmployees();
            } else {
                // The employee has left the branch being worked in, so they leave this list too.
                notify(`${res.data?.message || `Transferred to ${target.name}.`} Select ${target.name} at the top to see them.`);
                setIsModalOpen(false);
                fetchEmployees();
                navigate('/payroll/employees');
            }
        } catch (err) {
            toast.error(err.response?.data?.message || 'Could not transfer the employee.');
        } finally {
            setTransferringBranch(false);
        }
    };

    const handleOpenAdd = () => {
        navigate('/payroll/employees/new');
    };

    const handleOpenEdit = (emp) => {
        navigate(`/payroll/employees/edit/${emp._id}`);
    };

    const handleOpenStructure = (emp) => {
        setSelectedEmp(emp);
        const struct = emp.salaryStructure || {};
        setStructureForm({
            basic: struct.basic || 0,
            hra: struct.hra || 0,
            da: struct.da || 0,
            specialAllowance: struct.specialAllowance || 0,
            bonus: struct.bonus || 0,
            incentive: struct.incentive || 0,
            reimbursement: struct.reimbursement || 0,
            pf: struct.pf || 0,
            esi: struct.esi || 0,
            pt: struct.pt || 0,
            tds: struct.tds || 0,
            loan: struct.loan || 0,
            advance: struct.advance || 0,
            otherDeduction: struct.otherDeduction || 0
        });
        setModalMode('structure');
        setIsModalOpen(true);
    };

    // Form error state for validations
    const [formErrors, setFormErrors] = useState({});

    const validateEmployeeProfile = (form) => {
        const errors = {};

        // 0. Branch assignment validation
        if (!form.assignedBranches || form.assignedBranches.length === 0) {
            errors.assignedBranches = 'Please assign at least one branch to the employee.';
        }

        // 1. Mobile Number validation
        if (form.mobile && form.mobile.trim()) {
            const cleanMobile = form.mobile.trim().replace(/\D/g, '');
            if (cleanMobile.length < 8 || cleanMobile.length > 15) {
                errors.mobile = 'Mobile Number must be a valid contact number (8 to 15 digits)';
            }
        }

        // 2. PAN validation
        if (form.pan && form.pan.trim()) {
            const cleanPan = form.pan.trim().toUpperCase();
            const panRegex = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
            if (!panRegex.test(cleanPan)) {
                errors.pan = 'Invalid PAN format. Must be 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F)';
            }
        }

        // 3. Aadhaar Number validation
        if (form.aadhaar && form.aadhaar.trim()) {
            const cleanAadhaar = form.aadhaar.trim().replace(/\D/g, '');
            const aadhaarRegex = /^\d{12}$/;
            if (!aadhaarRegex.test(cleanAadhaar)) {
                errors.aadhaar = 'Invalid Aadhaar number. Must be a 12-digit numeric code.';
            }
        }

        // 4. UAN Number validation
        if (form.uan && form.uan.trim()) {
            const cleanUan = form.uan.trim().replace(/\D/g, '');
            const uanRegex = /^\d{12}$/;
            if (!uanRegex.test(cleanUan)) {
                errors.uan = 'Invalid UAN number. Must be a 12-digit numeric code.';
            }
        }

        // 5. PF Number validation
        if (form.pfNumber && form.pfNumber.trim()) {
            const cleanPf = form.pfNumber.trim().toUpperCase();
            const pfRegex = /^([A-Z]{2}\/?[A-Z]{3}\/?[0-9]{7}\/?[0-9]{3}\/?[0-9]{7}|[A-Z0-9\/]{10,25})$/i;
            if (!pfRegex.test(cleanPf)) {
                errors.pfNumber = 'Invalid PF Account No format (e.g. MH/BAN/0012345/000/0000123)';
            }
        }

        // 6. ESI Number validation
        if (form.esiNumber && form.esiNumber.trim()) {
            const cleanEsi = form.esiNumber.trim().replace(/\D/g, '');
            const esiRegex = /^\d{17}$/;
            if (!esiRegex.test(cleanEsi)) {
                errors.esiNumber = 'Invalid ESI Number. Must be a 17-digit numeric code.';
            }
        }

        // 7. IFSC Code validation
        if (form.ifscCode && form.ifscCode.trim()) {
            const cleanIfsc = form.ifscCode.trim().toUpperCase();
            const ifscRegex = /^[A-Z]{4}0[A-Z0-9]{6}$/;
            if (!ifscRegex.test(cleanIfsc)) {
                errors.ifscCode = 'Invalid IFSC Code format (e.g. SBIN0001234 - 4 letters, 0, 6 characters)';
            }
        }

        // 8. Family Member validations
        if (Array.isArray(form.familyDetails)) {
            form.familyDetails.forEach((fam, idx) => {
                const label = fam.name ? `${fam.relation} (${fam.name})` : `${fam.relation || 'Member'} ${idx + 1}`;
                if (fam.aadhaarNumber && fam.aadhaarNumber.trim()) {
                    const cleanFamAadhaar = fam.aadhaarNumber.trim().replace(/\D/g, '');
                    if (cleanFamAadhaar.length !== 12) {
                        errors[`family_aadhaar_${idx}`] = `Aadhaar number for ${label} must be exactly 12 digits.`;
                    }
                }
                if (fam.contactNumber && fam.contactNumber.trim()) {
                    const cleanMobile = fam.contactNumber.trim().replace(/\D/g, '');
                    if (cleanMobile.length !== 10) {
                        errors[`family_mobile_${idx}`] = `Mobile number for ${label} must be 10 digits.`;
                    }
                }
                if (fam.panNumber && fam.panNumber.trim()) {
                    const cleanPan = fam.panNumber.trim().toUpperCase();
                    if (!/^[A-Z]{5}[0-9]{4}[A-Z]{1}$/.test(cleanPan)) {
                        errors[`family_pan_${idx}`] = `PAN for ${label} must be valid format (e.g. ABCDE1234F).`;
                    }
                }
                if (fam.email && fam.email.trim()) {
                    if (!/^\S+@\S+\.\S+$/.test(fam.email.trim())) {
                        errors[`family_email_${idx}`] = `Email for ${label} is invalid.`;
                    }
                }
                if (fam.dob) {
                    if (new Date(fam.dob) > new Date()) {
                        errors[`family_dob_${idx}`] = `DOB for ${label} cannot be a future date.`;
                    }
                }
            });
        }

        // DOB -> Joining Date 18+ years validation
        if (form.dob && form.joiningDate) {
            const minJd = calculateMinJoiningDate(form.dob);
            if (minJd && form.joiningDate < minJd) {
                errors.joiningDate = "Joining Date must be on or after the employee's 18th birthday.";
            }
        }

        return errors;
    };

    const handleBasicSubmit = (e) => {
        if (e) e.preventDefault();

        // Perform validations
        const errors = validateEmployeeProfile(basicForm);
        setFormErrors(errors);

        if (Object.keys(errors).length > 0) {
            const firstErr = Object.values(errors)[0];
            toast.error(firstErr);
            return;
        }

        // Open pre-save confirmation modal
        setShowSaveConfirmModal(true);
    };

    const confirmAndSaveEmployee = async () => {
        try {
            setIsSaving(true);
            if (modalMode === 'add') {
                const created = await payrollService.createEmployee(basicForm);
                toast.success('Employee profile created successfully!');
                // Assign Asset: the chosen items go to the new employee now that the profile exists.
                const newEmployeeId = created.data?._id || created.data?.employee?._id;
                if (pendingAssets.length && newEmployeeId) {
                    try {
                        const assigned = await serialTransferService.assignEmployeeAssets(newEmployeeId, { assetIds: pendingAssets.map((asset) => asset._id) });
                        const count = assigned.data?.assigned ?? pendingAssets.length;
                        toast.success(`${count} ${count === 1 ? 'asset' : 'assets'} assigned to ${basicForm.name}`);
                    } catch (assignError) {
                        toast.error(`The profile is saved, but the assets were not assigned: ${assignError.response?.data?.message || assignError.message}. Assign them from Edit.`);
                    }
                }
                setPendingAssets([]);
            } else {
                const res = await payrollService.updateEmployee(selectedEmp._id, basicForm);
                // A new home branch takes the employee's assets along (as Branch Transfer does)
                const moved = res.data?.assetTransfer;
                if (moved) invalidateApiCache('/serial-transfers');
                if (moved?.error) {
                    toast.warn(`Employee profile details updated. ${moved.note}`, { autoClose: 10000 });
                } else {
                    toast.success(`Employee profile details updated successfully!${moved?.note ? ` ${moved.note}` : ''}`);
                }
            }
            // The employee is also a customer (created or updated with it): Customer Master reloads.
            invalidateApiCache('/customers');
            setShowSaveConfirmModal(false);
            setIsModalOpen(false);
            fetchEmployees();
            navigate('/payroll/employees');
        } catch (error) {
            console.error('Save employee error', error);
            toast.error(error.response?.data?.message || 'Failed to save employee profile');
        } finally {
            setIsSaving(false);
        }
    };

    const handleStructureSubmit = async (e) => {
        e.preventDefault();
        try {
            const structPayload = Object.keys(structureForm).reduce((acc, curr) => {
                acc[curr] = parseFloat(structureForm[curr]) || 0;
                return acc;
            }, {});

            await payrollService.updateEmployeeStructure(selectedEmp._id, structPayload);
            toast.success('Base salary structure updated successfully!');
            setIsModalOpen(false);
            fetchEmployees();
            navigate('/payroll/employees');
        } catch (error) {
            console.error('Save salary structure error', error);
            toast.error(error.response?.data?.message || 'Failed to save base salary structure');
        }
    };

    const handleDeleteEmployee = async (id) => {
        if (!window.confirm('Are you sure you want to delete this employee profile? This will clean up their current draft runs as well.')) return;
        try {
            await payrollService.deleteEmployee(id);
            toast.success('Employee profile deleted.');
            // The people dropdowns of every module stop offering them now.
            ['/users', '/salespersons', '/customers', '/csm', '/serial-transfers'].forEach((path) => invalidateApiCache(path));
            fetchEmployees();
        } catch (error) {
            console.error('Delete employee error', error);
            toast.error(error.response?.data?.message || 'Failed to delete employee profile');
        }
    };

    const handleExport = () => {
        if (!employees || employees.length === 0) {
            toast.warn("No employees available to export.");
            return;
        }
        const exportData = employees.map(emp => ({
            'Employee Name': emp.name,
            'EMP Code': emp.externalEmployeeCode || '',
            'Email': emp.email || '',
            'Mobile': emp.mobile || '',
            'PAN': emp.pan || '',
            'Aadhaar': emp.aadhaar || '',
            'UAN': emp.uan || '',
            'PF Number': emp.pfNumber || '',
            'ESI Number': emp.esiNumber || '',
            'Bank Name': emp.bankName || '',
            'Account Number': emp.accountNumber || '',
            'IFSC Code': emp.ifscCode || '',
            'Joining Date': formatDate(emp.joiningDate, ''),
            'DOB': formatDate(emp.dob, ''),
            'Department': emp.department || '',
            'Designation': emp.designation || '',
            'Worker Type': emp.workerType || 'PERMANENT WORKER',
            'Employee Type': emp.employeeType || 'ONSITE',
            'Status': emp.status || 'Active',
            'Basic Salary': emp.salaryStructure?.basic || 0,
            'HRA': emp.salaryStructure?.hra || 0,
            'DA': emp.salaryStructure?.da || 0,
            'Special Allowance': emp.salaryStructure?.specialAllowance || 0
        }));

        const ws = XLSX.utils.json_to_sheet(exportData);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Employees');
        XLSX.writeFile(wb, `Employees_List_${new Date().toISOString().slice(0, 10)}.xlsx`);
        toast.success("Employees list exported successfully!");
    };

    const inputClass = "w-full px-4 py-2 bg-slate-50 border border-slate-200 rounded-xl text-slate-700 font-medium focus:ring-2 focus:ring-primary-500 focus:border-primary-500 outline-none transition-all";
    const labelClass = "block text-xs font-bold text-slate-400 uppercase mb-1.5";

    // Options of the Reporting To (Main) / (Sub) pickers: active employees of every branch, plus the
    // one already chosen (`keep`) even if inactive, without the employee being edited and without the
    // person chosen in the other picker (`other`), so Main and Sub are always two different people.
    const reportingOptions = (keep, other) => (allEmployees.length ? allEmployees : employees)
        .filter(emp => (emp.status === 'Active' || !emp.status || String(emp._id) === String(keep))
            && String(emp._id) !== String(selectedEmp?._id)
            && (!other || String(emp._id) !== String(other)))
        .map(emp => {
            const bName = emp.branchId?.name || (Array.isArray(emp.assignedBranches) && emp.assignedBranches[0]?.name) || '';
            return {
                value: emp._id,
                label: `${emp.name}${emp.designation ? ` (${emp.designation})` : ''}${emp.employeeId ? ` - ID: ${emp.employeeId}` : ''}${bName ? ` - ${bName}` : ''}`
            };
        });

    const getStatusClass = (status) => {
        switch (status) {
            case 'Active':
                return 'bg-emerald-50 text-emerald-700 border-emerald-100';
            case 'Hold':
                return 'bg-amber-50 text-amber-700 border-amber-100';
            case 'Resigned':
                return 'bg-slate-100 text-slate-700 border-slate-200';
            default:
                return 'bg-slate-50 text-slate-500 border-slate-100';
        }
    };

    return (
        <div className="space-y-6">
            {!(isModalOpen || isCreatePage || isEditPage) ? (
                <>
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div>
                            <div className="flex items-center gap-3">
                            <h1 className="text-3xl font-black text-slate-900 tracking-tight">Employee Profiles</h1>
                            <span className="px-2.5 py-0.5 bg-primary-50 text-primary-700 font-black text-xs rounded-full border border-primary-200/80 shadow-xs">
                                Total: {allEmployees.length || employees.length}
                            </span>
                        </div>
                        <p className="text-xs font-semibold text-slate-500 mt-1">
                            Total Employees: <span className="font-bold text-slate-800">{allEmployees.length || employees.length}</span>
                            {employees.length !== (allEmployees.length || employees.length) && (
                                <span className="text-slate-400 ml-1.5">({employees.length} shown)</span>
                            )}
                        </p>
                    </div>
                <div className="flex items-center gap-3">
                    <button
                        onClick={() => navigate('/payroll/org-chart')}
                        className="flex items-center justify-center gap-2 px-5 py-3 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-bold transition-all shadow-md shadow-teal-600/20"
                        title="View Org Chart Module"
                    >
                        <MdAccountTree size={20} />
                        Org Chart
                    </button>
                    <button
                        onClick={handleExport}
                        className="flex items-center justify-center gap-2 px-5 py-3 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl font-bold transition-all shadow-sm"
                        title="Export Employees to Excel"
                    >
                        <MdDownload size={20} />
                        Export
                    </button>
                    {canCreate && (
                    <button
                        onClick={() => setIsImportModalOpen(true)}
                        className="flex items-center justify-center gap-2 px-5 py-3 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl font-bold transition-all shadow-sm"
                        title="Import Employees from Excel"
                    >
                        <MdUploadFile size={20} />
                        Import
                    </button>
                    )}
                    {canCreate && (
                    <button
                        onClick={handleOpenAdd}
                        className="flex items-center justify-center gap-2 px-5 py-3 bg-primary-600 hover:bg-primary-700 text-white rounded-xl font-bold transition-all shadow-lg shadow-primary-600/20"
                    >
                        <MdAdd size={20} />
                        Add Employee Profile
                    </button>
                    )}
                </div>
            </div>

            {/* Filter Bar with View Mode Toggle */}
            <div className="bg-white p-4 rounded-2xl border border-slate-100 shadow-sm space-y-3">
            <BranchChips multiple selected={viewBranchIds} onChange={changeViewBranches} onLoaded={keepAllowedViewBranches} />
            <div className="flex flex-col md:flex-row items-center justify-between gap-4">
                <div className="flex-1 relative w-full">
                    <MdSearch className="absolute left-3.5 top-3.5 text-slate-400" size={20} />
                    <input
                        type="text"
                        placeholder="Search employee by name or email..."
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        className="w-full pl-11 pr-4 py-2.5 bg-slate-50 border border-slate-100 rounded-xl outline-none focus:ring-2 focus:ring-primary-500 transition-all font-medium text-slate-700 text-sm"
                    />
                </div>
                <div className="flex items-center gap-3 w-full md:w-auto">
                    <div className="w-full md:w-48">
                        <select
                            value={statusFilter}
                            onChange={(e) => setStatusFilter(e.target.value)}
                            className="w-full px-4 py-2.5 bg-slate-50 border border-slate-100 rounded-xl outline-none focus:ring-2 focus:ring-primary-500 transition-all font-bold text-slate-500 text-sm"
                        >
                            <option value="">All Statuses</option>
                            <option value="Active">Active</option>
                            <option value="Hold">On Hold</option>
                            <option value="Resigned">Resigned</option>
                        </select>
                    </div>

                    {/* List / Card View Toggle */}
                    <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200/80 shrink-0">
                        <button
                            type="button"
                            onClick={() => setViewMode('list')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                                viewMode === 'list'
                                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                                    : 'text-slate-500 hover:text-slate-800'
                            }`}
                            title="List View"
                        >
                            <MdFormatListBulleted size={16} />
                            <span className="hidden sm:inline">List</span>
                        </button>
                        <button
                            type="button"
                            onClick={() => setViewMode('card')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                                viewMode === 'card'
                                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-xs'
                                    : 'text-slate-500 hover:text-slate-800'
                            }`}
                            title="Card View"
                        >
                            <MdGridView size={16} />
                            <span className="hidden sm:inline">Card</span>
                        </button>
                    </div>
                </div>
            </div>
            </div>

            {/* Employee Register Content (List / Card View) */}
            {loading && employees.length === 0 ? (
                <div className="flex items-center justify-center py-20 bg-white rounded-3xl border border-slate-100">
                    <div className="animate-spin rounded-full h-8 w-8 border-4 border-primary-500 border-t-transparent"></div>
                </div>
            ) : employees.length === 0 ? (
                <div className="p-16 text-center text-slate-400 font-bold bg-white rounded-3xl border border-slate-100">
                    No employee profiles found matching filter query.
                </div>
            ) : viewMode === 'card' ? (
                /* CARD VIEW GRID */
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {employees.map((emp) => {
                        const grossBase = Object.keys(emp.salaryStructure || {}).reduce((acc, curr) => {
                            const earnings = ['basic', 'hra', 'da', 'specialAllowance', 'bonus', 'incentive', 'reimbursement'];
                            if (earnings.includes(curr)) {
                                return acc + (emp.salaryStructure[curr] || 0);
                            }
                            return acc;
                        }, 0);

                        return (
                            <div key={emp._id} className="bg-white border border-slate-200/80 rounded-3xl p-5 shadow-sm hover:shadow-md transition-all flex flex-col justify-between space-y-4">
                                <div>
                                    {/* Card Header */}
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="flex items-center gap-3">
                                            {emp.photo ? (
                                                <img src={emp.photo} alt={emp.name} className="w-12 h-12 rounded-2xl object-cover border-2 border-teal-500 shadow-xs shrink-0" />
                                            ) : (
                                                <div className="w-12 h-12 rounded-2xl bg-teal-100 text-teal-800 font-black text-base flex items-center justify-center shrink-0 border border-teal-200 shadow-xs">
                                                    {emp.name ? emp.name.charAt(0).toUpperCase() : 'E'}
                                                </div>
                                            )}
                                            <div>
                                                <h3 className="font-bold text-slate-900 text-base line-clamp-1">{emp.name}</h3>
                                                <p className="text-xs text-slate-500 font-medium">{emp.designation || 'No Designation'}</p>
                                                <p className="text-[11px] text-slate-400 font-medium">{emp.department || 'No Department'}</p>
                                            </div>
                                        </div>
                                        <span className={`px-2.5 py-0.5 border rounded-full text-[10px] font-black uppercase tracking-wider shrink-0 ${getStatusClass(emp.status)}`}>
                                            {emp.status}
                                        </span>
                                    </div>

                                    {/* Badges */}
                                    <div className="flex items-center gap-1.5 flex-wrap mt-3">
                                        {emp.employeeId && (
                                            <span className="px-2 py-0.5 bg-primary-50 text-primary-700 font-black text-[10px] rounded-lg border border-primary-100">
                                                ID: {emp.employeeId}
                                            </span>
                                        )}
                                        {emp.externalEmployeeCode && (
                                            <span className="px-2 py-0.5 bg-primary-50 text-primary-700 font-mono font-bold text-[10px] rounded-lg border border-primary-100">
                                                Ext: {emp.externalEmployeeCode}
                                            </span>
                                        )}
                                        {emp.workerType && (
                                            <span className="px-1.5 py-0.5 bg-amber-50 text-amber-700 font-bold text-[10px] rounded-lg border border-amber-100">
                                                {emp.workerType}
                                            </span>
                                        )}
                                    </div>

                                    {/* Details */}
                                    <div className="mt-4 pt-3 border-t border-slate-100 space-y-1.5 text-xs text-slate-600">
                                        <div className="flex items-center justify-between">
                                            <span className="text-slate-400 font-medium">Email:</span>
                                            <span className="font-semibold text-slate-800 truncate max-w-[180px]">{emp.email || 'N/A'}</span>
                                        </div>
                                        <div className="flex items-center justify-between">
                                            <span className="text-slate-400 font-medium">Mobile:</span>
                                            <span className="font-semibold text-slate-800">{emp.mobile || 'N/A'}</span>
                                        </div>
                                        <div className="flex items-center justify-between">
                                            <span className="text-slate-400 font-medium">Joining Date:</span>
                                            <span className="font-semibold text-slate-800">{emp.joiningDate ? formatDate(emp.joiningDate) : 'N/A'}</span>
                                        </div>
                                        <div className="flex items-center justify-between">
                                            <span className="text-slate-400 font-medium">Monthly Gross:</span>
                                            <span className="font-bold text-slate-900">₹{grossBase.toLocaleString('en-IN')}</span>
                                        </div>
                                    </div>

                                    {/* Assigned Branches & Territories */}
                                    <div className="mt-3 pt-3 border-t border-slate-100 space-y-2">
                                        {Array.isArray(emp.assignedBranches) && emp.assignedBranches.length > 0 && (
                                            <div>
                                                <p className="text-[10px] font-bold text-slate-400 uppercase mb-1">Assigned Branches</p>
                                                <div className="flex flex-wrap gap-1">
                                                    {emp.assignedBranches.map(b => (
                                                        <span key={b._id || b} className="px-2 py-0.5 bg-teal-50 text-teal-700 font-bold text-[10px] rounded border border-teal-100">
                                                            📍 {b.name || b.branchPrefix || b.code || 'Branch'}
                                                        </span>
                                                    ))}
                                                </div>
                                            </div>
                                        )}

                                        {Array.isArray(emp.assignedTerritories) && emp.assignedTerritories.length > 0 && (
                                            <div>
                                                <p className="text-[10px] font-bold text-emerald-600 uppercase mb-1">Assigned Territories</p>
                                                <div className="flex flex-wrap gap-1">
                                                    {emp.assignedTerritories.map(t => (
                                                        <span key={t._id || t} className="px-2 py-0.5 bg-emerald-50 text-emerald-700 font-bold text-[10px] rounded border border-emerald-200">
                                                            🗺️ {t.name || t.code || 'Territory'}
                                                        </span>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {/* Actions */}
                                <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                                    {canSetSalary && (
                                    <button
                                        type="button"
                                        onClick={() => handleOpenStructure(emp)}
                                        className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 bg-teal-50 hover:bg-teal-600 text-teal-700 hover:text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
                                    >
                                        <MdAssignment size={15} />
                                        Structure
                                    </button>
                                    )}
                                    {canModify && (
                                    <button
                                        type="button"
                                        onClick={() => handleOpenEdit(emp)}
                                        className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 bg-primary-50 hover:bg-primary-600 text-primary-700 hover:text-white rounded-xl text-xs font-bold transition-all cursor-pointer"
                                    >
                                        <MdEdit size={15} />
                                        Edit
                                    </button>
                                    )}
                                    {canDelete && (
                                    <button
                                        type="button"
                                        onClick={() => handleDeleteEmployee(emp._id)}
                                        className="p-2 bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white rounded-xl text-xs transition-all cursor-pointer"
                                        title="Delete Profile"
                                    >
                                        <MdDelete size={16} />
                                    </button>
                                    )}
                                </div>
                            </div>
                        );
                    })}
                </div>
            ) : (
                /* LIST VIEW TABLE */
                <div className="bg-white border border-slate-100 shadow-sm rounded-3xl overflow-hidden">
                    <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                            <thead>
                                <tr className="bg-slate-50/70 text-slate-400 font-bold text-xs uppercase tracking-wider border-b border-slate-100">
                                    <th className="px-6 py-4">Employee Details</th>
                                    <th className="px-6 py-4">Department / Role</th>
                                    <th className="px-6 py-4">Joining Date</th>
                                    <th className="px-6 py-4">Structure Base</th>
                                    <th className="px-6 py-4">Status</th>
                                    <th className="px-6 py-4 text-center">Actions</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 font-semibold text-slate-700">
                                {employees.map((emp) => {
                                    const grossBase = Object.keys(emp.salaryStructure || {}).reduce((acc, curr) => {
                                        const earnings = ['basic', 'hra', 'da', 'specialAllowance', 'bonus', 'incentive', 'reimbursement'];
                                        if (earnings.includes(curr)) {
                                            return acc + (emp.salaryStructure[curr] || 0);
                                        }
                                        return acc;
                                    }, 0);

                                    return (
                                        <tr key={emp._id} className="hover:bg-slate-50/50 transition-colors">
                                            <td className="px-6 py-4">
                                                <div className="flex items-center gap-3">
                                                    {emp.photo ? (
                                                        <img src={emp.photo} alt={emp.name} className="w-10 h-10 rounded-full object-cover border-2 border-teal-500 shadow-sm shrink-0" />
                                                    ) : (
                                                        <div className="w-10 h-10 rounded-full bg-teal-100 text-teal-700 font-black text-sm flex items-center justify-center shrink-0 border border-teal-200">
                                                            {emp.name ? emp.name.charAt(0).toUpperCase() : 'E'}
                                                        </div>
                                                    )}
                                                    <div>
                                                        <div className="flex items-center gap-2 flex-wrap">
                                                            <p className="text-slate-900 font-bold text-base">{emp.name}</p>
                                                            {emp.employeeId && (
                                                                <span className="px-2 py-0.5 bg-primary-100 dark:bg-primary-950 text-primary-700 dark:text-primary-300 font-black text-[10px] rounded-lg">
                                                                    {emp.employeeId}
                                                                </span>
                                                            )}
                                                            {emp.externalEmployeeCode && (
                                                                <span className="px-2 py-0.5 bg-primary-50 text-primary-700 font-mono font-bold text-[10px] rounded-lg border border-primary-100">
                                                                    Ext: {emp.externalEmployeeCode}
                                                                </span>
                                                            )}
                                                            {emp.gender && (
                                                                <span className="px-1.5 py-0.5 bg-slate-100 text-slate-600 font-bold text-[10px] rounded-lg">
                                                                    {emp.gender}
                                                                </span>
                                                            )}
                                                            {emp.workerType && (
                                                                <span className="px-1.5 py-0.5 bg-amber-50 text-amber-700 font-bold text-[10px] rounded-lg border border-amber-100">
                                                                    {emp.workerType}
                                                                </span>
                                                            )}
                                                            {emp.employeeType && (
                                                                <span className="px-1.5 py-0.5 bg-purple-50 text-purple-700 font-bold text-[10px] rounded-lg border border-purple-100">
                                                                    {emp.employeeType}
                                                                </span>
                                                            )}
                                                        </div>
                                                        <div className="mt-1 space-y-0.5 text-xs">
                                                            <div className="flex items-center gap-1.5 text-slate-600">
                                                                <span className="text-slate-400 font-semibold">Email:</span>
                                                                {emp.email ? (
                                                                    <span className="font-semibold text-slate-700">{emp.email}</span>
                                                                ) : (
                                                                    <span className="text-slate-400 italic text-[11px]">No email registered</span>
                                                                )}
                                                            </div>
                                                            <div className="flex items-center gap-1.5 text-slate-600">
                                                                <span className="text-slate-400 font-semibold">Phone:</span>
                                                                {emp.mobile ? (
                                                                    <span className="font-semibold text-slate-700">{emp.mobile}</span>
                                                                ) : (
                                                                    <span className="text-slate-400 italic text-[11px]">No phone registered</span>
                                                                )}
                                                            </div>
                                                        </div>
                                                        {emp.reportingTo?.name && (
                                                            <p className="text-[11px] text-teal-600 font-medium mt-1">
                                                                Supervisor: {emp.reportingTo.name}
                                                            </p>
                                                        )}
                                                        {emp.secondaryReportingTo?.name && (
                                                            <p className="text-[11px] text-teal-600 font-medium">
                                                                Sub Supervisor: {emp.secondaryReportingTo.name}
                                                            </p>
                                                        )}
                                                    </div>
                                                </div>
                                            </td>
                                            <td className="px-6 py-4">
                                                <p className="text-slate-800">{emp.designation || 'N/A'}</p>
                                                <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                                                    <span className="text-xs text-slate-400">{emp.department || 'N/A'}</span>
                                                    {Array.isArray(emp.assignedBranches) && emp.assignedBranches.length > 0 ? (
                                                        emp.assignedBranches.map(b => (
                                                            <span key={b._id || b} className="px-1.5 py-0.5 bg-teal-50 text-teal-700 font-bold text-[10px] rounded border border-teal-100">
                                                                📍 {b.name || b.branchPrefix || b.code || 'Branch'}
                                                            </span>
                                                        ))
                                                    ) : emp.branchId?.name ? (
                                                        <span className="px-1.5 py-0.5 bg-slate-100 text-slate-600 font-bold text-[10px] rounded">
                                                            📍 {emp.branchId.name}
                                                        </span>
                                                    ) : null}
                                                    {Array.isArray(emp.assignedTerritories) && emp.assignedTerritories.length > 0 && (
                                                        emp.assignedTerritories.map(t => (
                                                            <span key={t._id || t} className="px-1.5 py-0.5 bg-emerald-50 text-emerald-700 font-bold text-[10px] rounded border border-emerald-200">
                                                                🗺️ {t.name || t.code || 'Territory'}
                                                            </span>
                                                        ))
                                                    )}
                                                </div>
                                            </td>
                                            <td className="px-6 py-4 text-sm text-slate-500">
                                                {emp.joiningDate ? formatDate(emp.joiningDate) : 'N/A'}
                                            </td>
                                            <td className="px-6 py-4">
                                                <p className="text-slate-900">₹{grossBase.toLocaleString('en-IN')}</p>
                                                <p className="text-xs text-slate-400">Monthly Gross</p>
                                            </td>
                                            <td className="px-6 py-4">
                                                <span className={`px-2.5 py-0.5 border rounded-full text-[10px] font-black uppercase tracking-wider ${getStatusClass(emp.status)}`}>
                                                    {emp.status}
                                                </span>
                                            </td>
                                            <td className="px-6 py-4">
                                                <div className="flex items-center justify-center gap-2">
                                                    {canSetSalary && (
                                                    <button
                                                        onClick={() => handleOpenStructure(emp)}
                                                        title="Configure Base Structure"
                                                        className="p-2 bg-teal-50 hover:bg-teal-600 text-teal-600 hover:text-white rounded-xl transition-all"
                                                    >
                                                        <MdAssignment size={16} />
                                                    </button>
                                                    )}
                                                    {canModify && (
                                                    <button
                                                        onClick={() => handleOpenEdit(emp)}
                                                        title="Edit Basic details"
                                                        className="p-2 bg-primary-50 hover:bg-primary-600 text-primary-600 hover:text-white rounded-xl transition-all"
                                                    >
                                                        <MdEdit size={16} />
                                                    </button>
                                                    )}
                                                    {canDelete && (
                                                    <button
                                                        onClick={() => handleDeleteEmployee(emp._id)}
                                                        title="Delete Profile"
                                                        className="p-2 bg-rose-50 hover:bg-rose-600 text-rose-600 hover:text-white rounded-xl transition-all"
                                                    >
                                                        <MdDelete size={16} />
                                                    </button>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    <div className="px-6 py-3.5 bg-slate-50/70 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 font-semibold">
                        <span>Showing <strong className="text-slate-800">{employees.length}</strong> of <strong className="text-slate-800">{allEmployees.length || employees.length}</strong> employee profiles</span>
                        <span className="px-2 py-0.5 bg-white text-primary-700 font-black rounded-lg border border-slate-200 shadow-2xs">Total: {allEmployees.length || employees.length}</span>
                    </div>
                </div>
            )}
            </>
            ) : (
                <div className="max-w-5xl mx-auto space-y-6 animate-in fade-in duration-200">
                    {/* Header bar */}
                        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-6 rounded-3xl border border-slate-100 shadow-sm">
                            <div className="flex items-center gap-4">
                                <button
                                    type="button"
                                    onClick={() => { setIsModalOpen(false); navigate('/payroll/employees'); }}
                                    className="p-3 bg-slate-50 hover:bg-slate-100 text-slate-600 rounded-2xl transition-all border border-slate-200"
                                >
                                    <MdArrowBack size={20} />
                                </button>
                                <div>
                                    <h1 className="text-xl font-black text-slate-900">
                                        {(modalMode === 'add' && 'Employee Profile') ||
                                        (modalMode === 'edit' && 'Edit Employee Details') ||
                                        (modalMode === 'structure' && `Base Structure: ${selectedEmp?.name}`) ||
                                        ''}
                                    </h1>
                                    <p className="text-xs text-slate-500 font-medium mt-0.5">
                                        {modalMode === 'structure' ? 'Manage base salary components & statutory setup' : 'Enter personal, statutory, and bank details for payroll'}
                                    </p>
                                </div>
                            </div>
                            <div className="flex items-center gap-3">
                                <button
                                    type="button"
                                    onClick={() => { setIsModalOpen(false); navigate('/payroll/employees'); }}
                                    className="px-6 py-3 rounded-2xl border border-slate-200 text-slate-600 font-black uppercase text-xs tracking-widest hover:bg-slate-50 transition-all"
                                >
                                    Cancel
                                </button>
                                {modalMode !== 'structure' && (
                                    <button
                                        type="submit"
                                        form="employee-profile-form"
                                        className="bg-primary-600 hover:bg-primary-700 text-white px-8 py-3 rounded-2xl font-black transition-all shadow-xl shadow-primary-600/20 uppercase text-xs tracking-widest active:scale-95"
                                    >
                                        {modalMode === 'add' ? 'Save Profile' : 'Update Profile'}
                                    </button>
                                )}
                            </div>
                        </div>

                        {/* Form Card Body */}
                        <div className="bg-white p-8 rounded-3xl border border-slate-100 shadow-sm">
                            {/* Forms */}
                            {modalMode !== 'structure' ? (
                                <form id="employee-profile-form" onSubmit={handleBasicSubmit} className="space-y-6">
                                    {/* Section 1: Basic Details */}
                                    <div>
                                        <h4 className="text-xs font-black text-teal-600 uppercase tracking-widest mb-4 border-b border-slate-50 pb-1.5">1. Basic Info</h4>

                                        {/* Employee Photo Upload Widget */}
                                        <div className="flex items-center gap-6 p-4 bg-slate-50 border border-slate-200 rounded-2xl mb-6">
                                            <div className="relative shrink-0">
                                                {basicForm.photo ? (
                                                    <img
                                                        src={basicForm.photo}
                                                        alt="Employee Photo"
                                                        className="w-20 h-20 rounded-2xl object-cover border-2 border-teal-500 shadow-md"
                                                    />
                                                ) : (
                                                    <div className="w-20 h-20 rounded-2xl bg-teal-50 border-2 border-dashed border-teal-300 flex flex-col items-center justify-center text-teal-600">
                                                        <MdPhotoCamera size={28} />
                                                        <span className="text-[10px] font-bold mt-1">Photo</span>
                                                    </div>
                                                )}
                                            </div>
                                            <div className="space-y-2">
                                                <label className="block text-xs font-bold text-slate-800 uppercase tracking-wider">
                                                    Employee Profile Photo
                                                </label>
                                                <div className="flex items-center gap-3">
                                                    <label className="px-4 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-bold text-xs cursor-pointer transition-all shadow-sm flex items-center gap-1.5">
                                                        <MdUploadFile size={16} />
                                                        <span>{basicForm.photo ? 'Change Photo' : 'Upload Photo'}</span>
                                                        <input
                                                            type="file"
                                                            accept="image/*"
                                                            onChange={handlePhotoUpload}
                                                            className="hidden"
                                                        />
                                                    </label>
                                                    {basicForm.photo && (
                                                        <button
                                                            type="button"
                                                            onClick={handleRemovePhoto}
                                                            className="px-4 py-2 border border-rose-200 text-rose-600 hover:bg-rose-50 rounded-xl font-bold text-xs transition-all"
                                                        >
                                                            Remove Photo
                                                        </button>
                                                    )}
                                                </div>
                                                <p className="text-[11px] text-slate-400 font-medium">Supports JPG, PNG or WEBP (Max size 5MB)</p>
                                            </div>
                                        </div>

                                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                            {modalMode === 'edit' && selectedEmp && canTransferBranch && (() => {
                                                const currentBranchId = String(selectedEmp.branchId?._id || selectedEmp.branchId || '');
                                                const currentBranchName = selectedEmp.branchId?.name
                                                    || transferBranchOptions.find((b) => String(b._id) === currentBranchId)?.name
                                                    || branches.find((b) => String(b._id) === currentBranchId)?.name
                                                    || 'No branch';
                                                const destinations = transferBranchOptions.filter((b) => String(b._id) !== currentBranchId);
                                                return (
                                                    <div className="md:col-span-3 bg-primary-50/50 p-4 border border-primary-100 rounded-2xl space-y-3">
                                                        <div className="flex items-center gap-2">
                                                            <MdLocationOn className="text-primary-600" size={18} />
                                                            <span className="text-sm font-black text-slate-800">Branch Transfer</span>
                                                        </div>
                                                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                                            <div>
                                                                <p className={labelClass}>Employee Name</p>
                                                                <p className="text-sm font-bold text-slate-800 break-words">{selectedEmp.name || basicForm.name || '-'}</p>
                                                            </div>
                                                            <div>
                                                                <p className={labelClass}>Employee Code</p>
                                                                <p className="text-sm font-bold text-slate-800">{selectedEmp.employeeId || basicForm.employeeId || '-'}</p>
                                                            </div>
                                                            <div>
                                                                <p className={labelClass}>Current Branch</p>
                                                                <p className="text-sm font-bold text-slate-800">{currentBranchName}</p>
                                                            </div>
                                                        </div>
                                                        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                                                            <div className="flex-1 min-w-0">
                                                                <label className={labelClass} htmlFor="employee-transfer-branch">Transfer To Branch</label>
                                                                <select
                                                                    id="employee-transfer-branch"
                                                                    value={transferBranchId}
                                                                    onChange={(e) => setTransferBranchId(e.target.value)}
                                                                    className={inputClass}
                                                                    disabled={transferringBranch || destinations.length === 0}
                                                                >
                                                                    <option value="">{destinations.length ? 'Select branch' : 'No other branch available'}</option>
                                                                    {destinations.map((b) => (
                                                                        <option key={b._id} value={b._id}>{b.name}{b.code ? ` (${b.code})` : ''}</option>
                                                                    ))}
                                                                </select>
                                                            </div>
                                                            <button
                                                                type="button"
                                                                onClick={handleTransferBranch}
                                                                disabled={!transferBranchId || transferringBranch}
                                                                className="px-5 py-2.5 bg-primary-600 hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl font-bold text-xs transition-all shadow-sm whitespace-nowrap"
                                                            >
                                                                {transferringBranch ? 'Transferring...' : 'Transfer'}
                                                            </button>
                                                        </div>
                                                        <p className="text-[11px] text-slate-500 font-medium">
                                                            The employee will be assigned to the selected branch and keeps the same Employee ID. Their login follows,
                                                            and so does every asset they hold, from whichever branch it is in (moved as a Branch Transfer).
                                                            Attendance, payroll, tickets and visits already saved keep their branch.
                                                        </p>
                                                    </div>
                                                );
                                            })()}
                                            <div className="md:col-span-3 bg-slate-50/80 p-4 border border-slate-200 rounded-2xl space-y-3">
                                                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                                                    <div className="flex items-center gap-2">
                                                        <label className={labelClass} style={{ marginBottom: 0 }}>Assign Branch</label>
                                                        <span className="px-2.5 py-0.5 bg-teal-100 text-teal-800 font-extrabold text-[11px] rounded-full border border-teal-200/60">
                                                            {(basicForm.assignedBranches || []).length} Assigned
                                                        </span>
                                                    </div>
                                                    <span className="text-[11px] text-slate-500 font-semibold">
                                                        Toggle button(s) to assign employee to single or multiple branches
                                                    </span>
                                                </div>

                                                {branches.length === 0 ? (
                                                    <p className="text-xs text-slate-400 italic">No active branches found in Master configuration.</p>
                                                ) : (
                                                    <div className="flex flex-wrap gap-3 pt-1">
                                                        {branches.map(b => {
                                                            const checked = (basicForm.assignedBranches || []).includes(b._id);
                                                            const isPrimary = basicForm.branchId === b._id;
                                                            return (
                                                                <button
                                                                    type="button"
                                                                    key={b._id}
                                                                    onClick={() => handleAssignedBranchToggle(b._id)}
                                                                    className={`group relative px-3.5 py-2.5 rounded-2xl text-xs font-extrabold border transition-all duration-200 flex items-center gap-3 cursor-pointer select-none active:scale-95 shadow-xs ${
                                                                        checked
                                                                            ? 'bg-gradient-to-r from-teal-600 to-emerald-600 text-white border-teal-600 shadow-md shadow-teal-500/20 ring-2 ring-teal-500/30'
                                                                            : 'bg-white text-slate-700 border-slate-200 hover:border-teal-400 hover:bg-teal-50/60'
                                                                    }`}
                                                                >
                                                                    <div className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out ${
                                                                        checked ? 'bg-white/30' : 'bg-slate-200 dark:bg-slate-700'
                                                                    }`}>
                                                                        <span className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-md ring-0 transition duration-200 ease-in-out ${
                                                                            checked ? 'translate-x-4' : 'translate-x-0'
                                                                        }`} />
                                                                    </div>

                                                                    <span className="tracking-tight">{b.name} ({b.branchPrefix || b.code})</span>

                                                                    {isPrimary && checked && (
                                                                        <span className="px-2 py-0.5 bg-black/20 text-white font-black text-[9px] uppercase tracking-wider rounded-md border border-white/20">
                                                                            PRIMARY
                                                                        </span>
                                                                    )}
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                )}

                                                {formErrors.assignedBranches && (
                                                    <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors.assignedBranches}</p>
                                                )}
                                            </div>
                                            <div>
                                                <div className="flex items-center justify-between gap-2 mb-1.5">
                                                    <label className={labelClass} style={{ marginBottom: 0 }}>Employee ID (Auto Generated)</label>
                                                    {modalMode === 'add' && basicForm.branchId && can('master_branches', 'modify') && (
                                                        <button
                                                            type="button"
                                                            onClick={handleOpenSeqModal}
                                                            className="inline-flex items-center gap-1.5 text-[11px] font-bold text-teal-700 bg-teal-50 hover:bg-teal-100 border border-teal-200/80 px-2.5 py-1 rounded-lg transition-all whitespace-nowrap active:scale-95 shadow-xs"
                                                            title="Set starting sequence number (e.g. 5001, 6001)"
                                                        >
                                                            <MdSettings size={13} className="text-teal-600" />
                                                            <span>Set Start Code</span>
                                                        </button>
                                                    )}
                                                </div>
                                                <input
                                                    type="text"
                                                    readOnly
                                                    value={basicForm.employeeId || ''}
                                                    className={`${inputClass} bg-slate-100 text-primary-600 font-black cursor-not-allowed`}
                                                    placeholder="Select Branch First"
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>External Employee Code</label>
                                                <input
                                                    type="text"
                                                    value={basicForm.externalEmployeeCode || ''}
                                                    onChange={(e) => setBasicForm({ ...basicForm, externalEmployeeCode: e.target.value })}
                                                    className={inputClass}
                                                    placeholder="e.g. EXT-102"
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Gender</label>
                                                <select
                                                    value={basicForm.gender || 'Male'}
                                                    onChange={(e) => setBasicForm({ ...basicForm, gender: e.target.value })}
                                                    className={inputClass}
                                                >
                                                    <option value="Male">Male</option>
                                                    <option value="Female">Female</option>
                                                    <option value="Other">Other</option>
                                                </select>
                                            </div>
                                            <div>
                                                <label className={labelClass}>Employee Name</label>
                                                <input
                                                    type="text"
                                                    required
                                                    value={basicForm.name}
                                                    onChange={(e) => setBasicForm({ ...basicForm, name: e.target.value })}
                                                    className={inputClass}
                                                    placeholder="Rajesh Kumar"
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Email Address</label>
                                                <input
                                                    type="email"
                                                    value={basicForm.email}
                                                    onChange={(e) => setBasicForm({ ...basicForm, email: e.target.value })}
                                                    className={inputClass}
                                                    placeholder="rajesh@company.com"
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Reporting To (Main)</label>
                                                <SearchableSelect
                                                    options={reportingOptions(basicForm.reportingTo, basicForm.secondaryReportingTo)}
                                                    value={basicForm.reportingTo || ''}
                                                    onChange={(val) => setBasicForm({ ...basicForm, reportingTo: val })}
                                                    placeholder="-- None (No Supervisor) --"
                                                    noResultsText="No active employee found"
                                                    inputClass="w-full px-3.5 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold text-slate-800 focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500 outline-none transition-all cursor-pointer"
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Reporting To (Sub)</label>
                                                <SearchableSelect
                                                    options={reportingOptions(basicForm.secondaryReportingTo, basicForm.reportingTo)}
                                                    value={basicForm.secondaryReportingTo || ''}
                                                    onChange={(val) => setBasicForm({ ...basicForm, secondaryReportingTo: val })}
                                                    placeholder="-- None --"
                                                    noResultsText="No active employee found"
                                                    inputClass="w-full px-3.5 py-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold text-slate-800 focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500 outline-none transition-all cursor-pointer"
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Mobile Number</label>
                                                <input
                                                    type="text"
                                                    maxLength={15}
                                                    value={basicForm.mobile}
                                                    onChange={(e) => {
                                                        const val = e.target.value.replace(/[^\d+ -]/g, '').slice(0, 15);
                                                        setBasicForm({ ...basicForm, mobile: val });
                                                        if (formErrors.mobile) setFormErrors({ ...formErrors, mobile: null });
                                                    }}
                                                    className={`${inputClass} ${formErrors.mobile ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/20' : ''}`}
                                                    placeholder="e.g. 9876543210"
                                                />
                                                {formErrors.mobile && (
                                                    <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors.mobile}</p>
                                                )}
                                            </div>
                                            <div>
                                                <label className={labelClass}>Date of Birth</label>
                                                <DateInput
                                                    type="date"
                                                    value={basicForm.dob}
                                                    onChange={(e) => {
                                                        const newDob = e.target.value;
                                                        setBasicForm({ ...basicForm, dob: newDob });
                                                        if (formErrors.joiningDate) setFormErrors({ ...formErrors, joiningDate: null });
                                                    }}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Joining Date</label>
                                                <DateInput
                                                    type="date"
                                                    required
                                                    value={basicForm.joiningDate}
                                                    min={calculateMinJoiningDate(basicForm.dob)}
                                                    onChange={(e) => {
                                                        setBasicForm({ ...basicForm, joiningDate: e.target.value });
                                                        if (formErrors.joiningDate) setFormErrors({ ...formErrors, joiningDate: null });
                                                    }}
                                                    className={`${inputClass} ${formErrors.joiningDate ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/20' : ''}`}
                                                />
                                                {formErrors.joiningDate && (
                                                    <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors.joiningDate}</p>
                                                )}
                                            </div>
                                            <div>
                                                <label className={labelClass}>Last Working Date</label>
                                                <DateInput
                                                    type="date"
                                                    value={basicForm.lastWorkingDate || ''}
                                                    onChange={(e) => setBasicForm({ ...basicForm, lastWorkingDate: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Department</label>
                                                <SearchableSelect
                                                    options={departments
                                                        .filter(d => d.isActive !== false || d.name === basicForm.department)
                                                        .map((d) => d.name)}
                                                    value={basicForm.department}
                                                    onChange={(val) => setBasicForm({ ...basicForm, department: val })}
                                                    placeholder="Select Department"
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Designation</label>
                                                <SearchableSelect
                                                    options={designations
                                                        .filter(d => d.isActive !== false || d.name === basicForm.designation)
                                                        .map((d) => d.name)}
                                                    value={basicForm.designation}
                                                    onChange={(val) => setBasicForm({ ...basicForm, designation: val })}
                                                    placeholder="Select Designation"
                                                />
                                            </div>

                                            {/* Assign Territory - Conditionally shown for Service Engineer */}
                                            {basicForm.designation && basicForm.designation.trim().toLowerCase() === 'service engineer' && (
                                                <div className="md:col-span-3 bg-emerald-50/80 p-4 border border-emerald-200 rounded-2xl space-y-3 transition-all">
                                                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                                                        <div className="flex items-center gap-2">
                                                            <label className="text-xs font-bold text-emerald-800 uppercase tracking-wider">Assign Territory</label>
                                                            <span className="px-2.5 py-0.5 bg-emerald-200/70 text-emerald-900 font-extrabold text-[11px] rounded-full border border-emerald-300">
                                                                {(basicForm.assignedTerritories || []).length} Assigned
                                                            </span>
                                                        </div>
                                                        <span className="text-[11px] text-emerald-700 font-medium">
                                                            Assign one or multiple territories to this Service Engineer
                                                        </span>
                                                    </div>

                                                    {territories.length === 0 ? (
                                                        <p className="text-xs text-slate-500 italic">No active territories found in Master configuration.</p>
                                                    ) : (
                                                        <div className="flex flex-wrap gap-2.5 pt-1">
                                                            {territories.map(t => {
                                                                const checked = (basicForm.assignedTerritories || []).includes(t._id);
                                                                return (
                                                                    <button
                                                                        type="button"
                                                                        key={t._id}
                                                                        onClick={() => handleAssignedTerritoryToggle(t._id)}
                                                                        className={`px-3.5 py-2 rounded-xl text-xs font-bold border transition-all flex items-center gap-2 cursor-pointer select-none active:scale-95 ${
                                                                            checked
                                                                                ? 'bg-emerald-600 text-white border-emerald-600 shadow-md shadow-emerald-600/20 ring-2 ring-emerald-500/30'
                                                                                : 'bg-white text-slate-700 border-slate-200 hover:border-emerald-400 hover:bg-emerald-50/50'
                                                                        }`}
                                                                    >
                                                                        <div className={`w-4 h-4 rounded border flex items-center justify-center transition-all ${
                                                                            checked ? 'bg-white text-emerald-600 border-white' : 'border-slate-300 bg-white'
                                                                        }`}>
                                                                            {checked && <MdCheck size={12} className="stroke-[3]" />}
                                                                        </div>
                                                                        <span>{t.name} ({t.code || 'TERR'})</span>
                                                                    </button>
                                                                );
                                                            })}
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                            <div>
                                                <label className={labelClass}>Profile Status</label>
                                                <select
                                                    value={basicForm.status}
                                                    onChange={(e) => setBasicForm({ ...basicForm, status: e.target.value })}
                                                    className={inputClass}
                                                >
                                                    <option value="Active">Active</option>
                                                    <option value="Hold">On Hold</option>
                                                    <option value="Resigned">Resigned</option>
                                                </select>
                                            </div>
                                            <div>
                                                <label className={labelClass}>Worker Type</label>
                                                <select
                                                    value={basicForm.workerType || 'PERMANENT WORKER'}
                                                    onChange={(e) => setBasicForm({ ...basicForm, workerType: e.target.value })}
                                                    className={inputClass}
                                                >
                                                    <option value="PERMANENT WORKER">PERMANENT WORKER</option>
                                                    <option value="CONTRACTUAL WORKER">CONTRACTUAL WORKER</option>
                                                </select>
                                            </div>
                                            <div>
                                                <label className={labelClass}>Type of Employee</label>
                                                <select
                                                    value={basicForm.employeeType || 'ONSITE'}
                                                    onChange={(e) => setBasicForm({ ...basicForm, employeeType: e.target.value })}
                                                    className={inputClass}
                                                >
                                                    <option value="ONSITE">ONSITE</option>
                                                    <option value="OFFSITE">OFFSITE</option>
                                                    <option value="WORK FROM HOME">WORK FROM HOME</option>
                                                </select>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Section 2: Identification Details */}
                                    <div>
                                        <h4 className="text-xs font-black text-teal-600 uppercase tracking-widest mb-4 border-b border-slate-50 pb-1.5">2. PAN, Aadhaar, UAN & Registration</h4>
                                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                            <div>
                                                <label className={labelClass}>PAN (Income Tax)</label>
                                                <input
                                                    type="text"
                                                    maxLength={10}
                                                    value={basicForm.pan}
                                                    onChange={(e) => {
                                                        const val = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);
                                                        setBasicForm({ ...basicForm, pan: val });
                                                        if (formErrors.pan) setFormErrors({ ...formErrors, pan: null });
                                                    }}
                                                    className={`${inputClass} uppercase ${formErrors.pan ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/20' : ''}`}
                                                    placeholder="ABCDE1234F"
                                                />
                                                {formErrors.pan && (
                                                    <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors.pan}</p>
                                                )}
                                            </div>
                                            <div>
                                                <label className={labelClass}>Aadhaar Number</label>
                                                <input
                                                    type="text"
                                                    maxLength={12}
                                                    value={basicForm.aadhaar}
                                                    onChange={(e) => {
                                                        const val = e.target.value.replace(/\D/g, '').slice(0, 12);
                                                        setBasicForm({ ...basicForm, aadhaar: val });
                                                        if (formErrors.aadhaar) setFormErrors({ ...formErrors, aadhaar: null });
                                                    }}
                                                    className={`${inputClass} ${formErrors.aadhaar ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/20' : ''}`}
                                                    placeholder="123456789012"
                                                />
                                                {formErrors.aadhaar && (
                                                    <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors.aadhaar}</p>
                                                )}
                                            </div>
                                            <div>
                                                <label className={labelClass}>UAN Number (PF)</label>
                                                <input
                                                    type="text"
                                                    maxLength={12}
                                                    value={basicForm.uan}
                                                    onChange={(e) => {
                                                        const val = e.target.value.replace(/\D/g, '').slice(0, 12);
                                                        setBasicForm({ ...basicForm, uan: val });
                                                        if (formErrors.uan) setFormErrors({ ...formErrors, uan: null });
                                                    }}
                                                    className={`${inputClass} ${formErrors.uan ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/20' : ''}`}
                                                    placeholder="100123456789"
                                                />
                                                {formErrors.uan && (
                                                    <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors.uan}</p>
                                                )}
                                            </div>
                                            <div>
                                                <label className={labelClass}>PF Account No</label>
                                                <input
                                                    type="text"
                                                    maxLength={25}
                                                    value={basicForm.pfNumber}
                                                    onChange={(e) => {
                                                        const val = e.target.value.toUpperCase().replace(/[^A-Z0-9\/]/g, '').slice(0, 25);
                                                        setBasicForm({ ...basicForm, pfNumber: val });
                                                        if (formErrors.pfNumber) setFormErrors({ ...formErrors, pfNumber: null });
                                                    }}
                                                    className={`${inputClass} uppercase ${formErrors.pfNumber ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/20' : ''}`}
                                                    placeholder="MH/BAN/0012345/000/0001234"
                                                />
                                                {formErrors.pfNumber && (
                                                    <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors.pfNumber}</p>
                                                )}
                                            </div>
                                            <div>
                                                <label className={labelClass}>ESI Insurance IP</label>
                                                <input
                                                    type="text"
                                                    maxLength={17}
                                                    value={basicForm.esiNumber}
                                                    onChange={(e) => {
                                                        const val = e.target.value.replace(/\D/g, '').slice(0, 17);
                                                        setBasicForm({ ...basicForm, esiNumber: val });
                                                        if (formErrors.esiNumber) setFormErrors({ ...formErrors, esiNumber: null });
                                                    }}
                                                    className={`${inputClass} ${formErrors.esiNumber ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/20' : ''}`}
                                                    placeholder="3100123456789001"
                                                />
                                                {formErrors.esiNumber && (
                                                    <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors.esiNumber}</p>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    {/* Section 3: Banking Info */}
                                    <div>
                                        <h4 className="text-xs font-black text-teal-600 uppercase tracking-widest mb-4 border-b border-slate-50 pb-1.5">3. Bank Account Setup</h4>
                                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                                            <div>
                                                <label className={labelClass}>Bank Name</label>
                                                <input
                                                    type="text"
                                                    value={basicForm.bankName}
                                                    onChange={(e) => setBasicForm({ ...basicForm, bankName: e.target.value })}
                                                    className={inputClass}
                                                    placeholder="HDFC Bank"
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Account Number</label>
                                                <input
                                                    type="text"
                                                    value={basicForm.accountNumber}
                                                    onChange={(e) => setBasicForm({ ...basicForm, accountNumber: e.target.value })}
                                                    className={inputClass}
                                                    placeholder="50100012345678"
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>IFSC Code</label>
                                                <input
                                                    type="text"
                                                    maxLength={11}
                                                    value={basicForm.ifscCode}
                                                    onChange={(e) => {
                                                        const val = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 11);
                                                        setBasicForm({ ...basicForm, ifscCode: val });
                                                        if (formErrors.ifscCode) setFormErrors({ ...formErrors, ifscCode: null });
                                                    }}
                                                    className={`${inputClass} uppercase ${formErrors.ifscCode ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/20' : ''}`}
                                                    placeholder="HDFC0001234"
                                                />
                                                {formErrors.ifscCode && (
                                                    <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors.ifscCode}</p>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    {/* Section 4: Family Information (Collapsible Panel) */}
                                    <div className="border border-slate-200 rounded-2xl overflow-hidden bg-white shadow-xs">
                                        <div 
                                            onClick={() => setIsFamilySectionOpen(!isFamilySectionOpen)}
                                            className="flex items-center justify-between p-4 bg-slate-50 hover:bg-slate-100/80 cursor-pointer transition-all border-b border-slate-200/60 select-none"
                                        >
                                            <div className="flex items-center gap-3">
                                                <span className="text-slate-600 font-bold text-base">
                                                    {isFamilySectionOpen ? '▼' : '▶'}
                                                </span>
                                                <h4 className="text-xs font-black text-teal-600 uppercase tracking-widest flex items-center gap-2">
                                                    <MdContactPhone size={16} />
                                                    <span>4. Family Information</span>
                                                </h4>
                                                {basicForm.familyDetails?.length > 0 && (
                                                    <span className="bg-teal-100 text-teal-800 text-[11px] font-bold px-2.5 py-0.5 rounded-full">
                                                        {basicForm.familyDetails.length} {basicForm.familyDetails.length === 1 ? 'member' : 'members'}
                                                    </span>
                                                )}
                                            </div>

                                            <div className="flex items-center gap-3" onClick={(e) => e.stopPropagation()}>
                                                <button
                                                    type="button"
                                                    onClick={handleAddFamilyMember}
                                                    className="flex items-center gap-1.5 px-3 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs"
                                                >
                                                    <MdAdd size={16} />
                                                    <span>Add Family Member</span>
                                                </button>
                                            </div>
                                        </div>

                                        {isFamilySectionOpen && (
                                            <div className="p-5 space-y-4 bg-white">
                                                {(!basicForm.familyDetails || basicForm.familyDetails.length === 0) ? (
                                                    <div className="p-6 bg-slate-50 border border-dashed border-slate-200 rounded-2xl text-center">
                                                        <p className="text-xs font-semibold text-slate-500">No family details added yet.</p>
                                                        <button
                                                            type="button"
                                                            onClick={handleAddFamilyMember}
                                                            className="mt-2 text-xs font-black text-teal-600 hover:underline"
                                                        >
                                                            + Click to add a family member
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <div className="space-y-3">
                                                        {basicForm.familyDetails.map((fam, idx) => {
                                                            const isCardOpen = openFamilyCards[idx] !== undefined ? openFamilyCards[idx] : !fam.name;
                                                            return (
                                                                <div key={idx} className="border border-slate-200 rounded-2xl overflow-hidden bg-slate-50/50">
                                                                    {/* Per-Entry Accordion Header */}
                                                                    <div 
                                                                        onClick={() => toggleFamilyCard(idx)}
                                                                        className="flex items-center justify-between px-4 py-3 bg-slate-100/70 hover:bg-slate-100 cursor-pointer select-none border-b border-slate-200/50"
                                                                    >
                                                                        <div className="flex items-center gap-2.5">
                                                                            <span className="text-slate-500 font-bold text-xs">
                                                                                {isCardOpen ? '▼' : '▶'}
                                                                            </span>
                                                                            <span className="font-bold text-xs text-slate-800">
                                                                                {fam.relation || 'Member'} {fam.name ? `- ${fam.name}` : ''}
                                                                            </span>
                                                                            {fam.isEmergencyContact && (
                                                                                <span className="bg-rose-100 text-rose-700 text-[10px] font-black uppercase px-2 py-0.5 rounded-md">
                                                                                    Emergency Contact
                                                                                </span>
                                                                            )}
                                                                        </div>
                                                                        <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => handleRemoveFamilyMember(idx)}
                                                                                className="p-1.5 text-rose-500 hover:bg-rose-100 rounded-lg transition-all"
                                                                                title="Remove family member"
                                                                            >
                                                                                <MdDelete size={16} />
                                                                            </button>
                                                                        </div>
                                                                    </div>

                                                                    {/* Per-Entry Form Card Content */}
                                                                    {isCardOpen && (
                                                                        <div className="p-4 space-y-4 bg-white">
                                                                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                                                                {/* Row 1: Relation & Name */}
                                                                                <div>
                                                                                    <label className={labelClass}>Relation *</label>
                                                                                    <select
                                                                                        value={fam.relation || 'Father'}
                                                                                        onChange={(e) => handleUpdateFamilyMember(idx, 'relation', e.target.value)}
                                                                                        className={inputClass}
                                                                                    >
                                                                                        <option value="Father">Father</option>
                                                                                        <option value="Mother">Mother</option>
                                                                                        <option value="Spouse">Spouse</option>
                                                                                        <option value="Wife">Wife</option>
                                                                                        <option value="Husband">Husband</option>
                                                                                        <option value="Child">Child</option>
                                                                                        <option value="Son">Son</option>
                                                                                        <option value="Daughter">Daughter</option>
                                                                                        <option value="Sibling">Sibling</option>
                                                                                        <option value="Other">Other</option>
                                                                                    </select>
                                                                                </div>

                                                                                <div>
                                                                                    <label className={labelClass}>Full Name *</label>
                                                                                    <input
                                                                                        type="text"
                                                                                        placeholder="Family member full name"
                                                                                        value={fam.name || ''}
                                                                                        onChange={(e) => handleUpdateFamilyMember(idx, 'name', e.target.value)}
                                                                                        className={inputClass}
                                                                                    />
                                                                                </div>

                                                                                {/* Row 2: Mobile Number & Aadhaar Number */}
                                                                                <div>
                                                                                    <label className={labelClass}>Mobile Number</label>
                                                                                    <input
                                                                                        type="text"
                                                                                        maxLength={10}
                                                                                        placeholder="10-digit mobile number"
                                                                                        value={fam.contactNumber || ''}
                                                                                        onChange={(e) => handleUpdateFamilyMember(idx, 'contactNumber', e.target.value)}
                                                                                        className={`${inputClass} ${formErrors[`family_mobile_${idx}`] ? 'border-rose-500 ring-2 ring-rose-500/20' : ''}`}
                                                                                    />
                                                                                    {formErrors[`family_mobile_${idx}`] && (
                                                                                        <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors[`family_mobile_${idx}`]}</p>
                                                                                    )}
                                                                                </div>

                                                                                <div>
                                                                                    <label className={labelClass}>Aadhaar Number</label>
                                                                                    <input
                                                                                        type="text"
                                                                                        maxLength={12}
                                                                                        placeholder="12-digit Aadhaar number"
                                                                                        value={fam.aadhaarNumber || ''}
                                                                                        onChange={(e) => handleUpdateFamilyMember(idx, 'aadhaarNumber', e.target.value)}
                                                                                        className={`${inputClass} ${formErrors[`family_aadhaar_${idx}`] ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/20' : ''}`}
                                                                                    />
                                                                                    {formErrors[`family_aadhaar_${idx}`] && (
                                                                                        <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors[`family_aadhaar_${idx}`]}</p>
                                                                                    )}
                                                                                </div>

                                                                                {/* Row 3: PAN Number & Email ID */}
                                                                                <div>
                                                                                    <label className={labelClass}>PAN Number</label>
                                                                                    <input
                                                                                        type="text"
                                                                                        maxLength={10}
                                                                                        placeholder="e.g. ABCDE1234F"
                                                                                        value={fam.panNumber || ''}
                                                                                        onChange={(e) => handleUpdateFamilyMember(idx, 'panNumber', e.target.value)}
                                                                                        className={`${inputClass} uppercase ${formErrors[`family_pan_${idx}`] ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/20' : ''}`}
                                                                                    />
                                                                                    {formErrors[`family_pan_${idx}`] && (
                                                                                        <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors[`family_pan_${idx}`]}</p>
                                                                                    )}
                                                                                </div>

                                                                                <div>
                                                                                    <label className={labelClass}>Email ID</label>
                                                                                    <input
                                                                                        type="email"
                                                                                        placeholder="email@example.com"
                                                                                        value={fam.email || ''}
                                                                                        onChange={(e) => handleUpdateFamilyMember(idx, 'email', e.target.value)}
                                                                                        className={`${inputClass} ${formErrors[`family_email_${idx}`] ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/20' : ''}`}
                                                                                    />
                                                                                    {formErrors[`family_email_${idx}`] && (
                                                                                        <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors[`family_email_${idx}`]}</p>
                                                                                    )}
                                                                                </div>

                                                                                {/* Row 4: Date of Birth & Gender */}
                                                                                <div>
                                                                                    <label className={labelClass}>Date of Birth</label>
                                                                                    <DateInput
                                                                                        type="date"
                                                                                        max={new Date().toISOString().split('T')[0]}
                                                                                        value={fam.dob ? new Date(fam.dob).toISOString().split('T')[0] : ''}
                                                                                        onChange={(e) => handleUpdateFamilyMember(idx, 'dob', e.target.value)}
                                                                                        className={`${inputClass} ${formErrors[`family_dob_${idx}`] ? 'border-rose-500 ring-2 ring-rose-500/20 bg-rose-50/20' : ''}`}
                                                                                    />
                                                                                    {formErrors[`family_dob_${idx}`] && (
                                                                                        <p className="text-[11px] font-semibold text-rose-500 mt-1">{formErrors[`family_dob_${idx}`]}</p>
                                                                                    )}
                                                                                </div>

                                                                                <div>
                                                                                    <label className={labelClass}>Gender</label>
                                                                                    <select
                                                                                        value={fam.gender || 'Male'}
                                                                                        onChange={(e) => handleUpdateFamilyMember(idx, 'gender', e.target.value)}
                                                                                        className={inputClass}
                                                                                    >
                                                                                        <option value="Male">Male</option>
                                                                                        <option value="Female">Female</option>
                                                                                        <option value="Other">Other</option>
                                                                                    </select>
                                                                                </div>
                                                                            </div>

                                                                            {/* Row 5: Emergency Contact */}
                                                                            <div className="pt-2 border-t border-slate-100 flex justify-between items-center">
                                                                                <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-700 select-none">
                                                                                    <input
                                                                                        type="checkbox"
                                                                                        checked={fam.isEmergencyContact || false}
                                                                                        onChange={(e) => handleUpdateFamilyMember(idx, 'isEmergencyContact', e.target.checked)}
                                                                                        className="w-4 h-4 text-teal-600 rounded focus:ring-teal-500"
                                                                                    />
                                                                                    <span>Emergency Contact</span>
                                                                                </label>
                                                                                <div className="flex items-center gap-3">
                                                                                    <button
                                                                                        type="button"
                                                                                        onClick={() => toggleFamilyCard(idx)}
                                                                                        className="flex items-center gap-1 px-3.5 py-1.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs"
                                                                                    >
                                                                                        <MdCheck size={16} />
                                                                                        <span>Done / Collapse</span>
                                                                                    </button>
                                                                                    <button
                                                                                        type="button"
                                                                                        onClick={() => handleRemoveFamilyMember(idx)}
                                                                                        className="text-xs font-bold text-rose-500 hover:underline"
                                                                                    >
                                                                                        Remove
                                                                                    </button>
                                                                                </div>
                                                                            </div>
                                                                        </div>
                                                                    )}
                                                                </div>
                                                            );
                                                        })}
                                                    </div>
                                                )}
                                            </div>
                                        )}
                                    </div>

                                    {/* Section 5: Assign Asset / Asset Transfer (company items given to the employee) */}
                                    <EmployeeAssets
                                        employeeId={modalMode === 'edit' ? selectedEmp?._id : null}
                                        employeeName={basicForm.name || selectedEmp?.name || ''}
                                        employees={allEmployees.length ? allEmployees : employees}
                                        pending={pendingAssets}
                                        onPendingChange={setPendingAssets}
                                        reloadKey={assetsReloadKey}
                                    />

                                    <div className="pt-5 border-t border-slate-100 flex justify-end gap-3">
                                        <button
                                            type="button"
                                            onClick={() => { setIsModalOpen(false); navigate('/payroll/employees'); }}
                                            className="px-6 py-2.5 border border-slate-200 text-slate-600 font-bold rounded-xl hover:bg-slate-50 transition-colors"
                                        >
                                            Cancel
                                        </button>
                                        <button
                                            type="submit"
                                            className="flex items-center gap-2 px-6 py-2.5 bg-primary-600 text-white font-bold rounded-xl hover:bg-primary-700 transition-colors shadow-lg shadow-primary-600/20"
                                        >
                                            <MdSave size={18} />
                                            {modalMode === 'add' ? 'Save Profile Details' : 'Update Basic Info'}
                                        </button>
                                    </div>
                                </form>
                            ) : (
                                <form onSubmit={handleStructureSubmit} className="space-y-6">
                                    {/* Component Section: Earnings */}
                                    <div>
                                        <h4 className="text-xs font-black text-emerald-600 uppercase tracking-widest mb-4 border-b border-slate-50 pb-1.5 flex items-center justify-between">
                                            <span>1. Fixed Gross Earnings (Monthly)</span>
                                            <span className="text-[10px] text-slate-400 font-medium lowercase">calculated automatically into payslip</span>
                                        </h4>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                                            <div>
                                                <label className={labelClass}>Basic Pay *</label>
                                                <input
                                                    type="number"
                                                    required
                                                    value={structureForm.basic}
                                                    onChange={(e) => setStructureForm({ ...structureForm, basic: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>HRA (House Rent)</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.hra}
                                                    onChange={(e) => setStructureForm({ ...structureForm, hra: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Dearness Allowance (DA)</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.da}
                                                    onChange={(e) => setStructureForm({ ...structureForm, da: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Special Allowance</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.specialAllowance}
                                                    onChange={(e) => setStructureForm({ ...structureForm, specialAllowance: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Statutory Bonus Component</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.bonus}
                                                    onChange={(e) => setStructureForm({ ...structureForm, bonus: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Sales Incentive Base</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.incentive}
                                                    onChange={(e) => setStructureForm({ ...structureForm, incentive: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Fixed Reimbursements</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.reimbursement}
                                                    onChange={(e) => setStructureForm({ ...structureForm, reimbursement: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                        </div>
                                    </div>

                                    {/* Component Section: Deductions */}
                                    <div>
                                        <h4 className="text-xs font-black text-rose-600 uppercase tracking-widest mb-4 border-b border-slate-50 pb-1.5 flex items-center justify-between">
                                            <span>2. Standard Deductions (Monthly)</span>
                                            <span className="text-[10px] text-slate-400 font-medium lowercase">statutory and operational deductions</span>
                                        </h4>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                                            <div>
                                                <label className={labelClass}>PF Deduction (Employee)</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.pf}
                                                    onChange={(e) => setStructureForm({ ...structureForm, pf: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>ESI Contribution</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.esi}
                                                    onChange={(e) => setStructureForm({ ...structureForm, esi: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Professional Tax (PT)</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.pt}
                                                    onChange={(e) => setStructureForm({ ...structureForm, pt: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>TDS / Income Tax</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.tds}
                                                    onChange={(e) => setStructureForm({ ...structureForm, tds: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Loan EMI Repayment</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.loan}
                                                    onChange={(e) => setStructureForm({ ...structureForm, loan: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Salary Advance Dues</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.advance}
                                                    onChange={(e) => setStructureForm({ ...structureForm, advance: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                            <div>
                                                <label className={labelClass}>Other Recurring Deduction</label>
                                                <input
                                                    type="number"
                                                    value={structureForm.otherDeduction}
                                                    onChange={(e) => setStructureForm({ ...structureForm, otherDeduction: e.target.value })}
                                                    className={inputClass}
                                                />
                                            </div>
                                        </div>
                                    </div>

                                    <div className="pt-5 border-t border-slate-100 flex justify-end gap-3">
                                        <button
                                            type="button"
                                            onClick={() => { setIsModalOpen(false); navigate('/payroll/employees'); }}
                                            className="px-6 py-2.5 border border-slate-200 text-slate-600 font-bold rounded-xl hover:bg-slate-50 transition-colors"
                                        >
                                            Cancel
                                        </button>
                                        <button
                                            type="submit"
                                            className="flex items-center gap-2 px-6 py-2.5 bg-primary-600 text-white font-bold rounded-xl hover:bg-primary-700 transition-colors shadow-lg shadow-primary-600/20"
                                        >
                                            <MdSave size={18} />
                                            Update Base Structure
                                        </button>
                                    </div>
                                </form>
                            )}
                        </div>
                </div>
            )}

            {/* Import Modal */}
            <ImportWizard
                isOpen={isImportModalOpen}
                onClose={() => setIsImportModalOpen(false)}
                title="Import Employees"
                module="employees"
                onDownloadTemplate={importService.getEmployeeTemplate}
                onImported={() => {
                    // New employees get logins and engineer records (cached user and payroll lists).
                    invalidateApiCache('/payroll');
                    invalidateApiCache('/users');
                    invalidateApiCache('/customers');
                    fetchEmployees();
                }}
            />

            {/* Custom Sequence Setup Modal using Modal.jsx Portal */}
            <Modal
                isOpen={seqModalOpen}
                onClose={() => setSeqModalOpen(false)}
                title="Configure Starting Sequence"
                maxWidth="max-w-md"
                footer={
                    <>
                        <button
                            type="button"
                            onClick={() => setSeqModalOpen(false)}
                            className="px-6 py-2.5 rounded-xl border border-slate-200 text-slate-600 font-bold text-xs uppercase tracking-wider hover:bg-slate-50 transition-all"
                        >
                            Cancel
                        </button>
                        <button
                            type="button"
                            onClick={handleSaveSeq}
                            disabled={savingSeq}
                            className="px-6 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-black text-xs uppercase tracking-wider transition-all shadow-lg shadow-teal-600/20 active:scale-95"
                        >
                            {savingSeq ? 'Saving...' : 'Save & Update Sequence'}
                        </button>
                    </>
                }
            >
                {(() => {
                    const selBranch = branches.find(b => b._id === basicForm.branchId);
                    const prefix = selBranch?.branchPrefix || selBranch?.code || 'EMP';
                    const seqNum = parseInt(customSeqValue, 10) || 1;
                    const previewId = `${prefix}${seqNum}`;
                    return (
                        <form onSubmit={handleSaveSeq} className="space-y-5">
                            <div className="p-4 bg-teal-50 border border-teal-100 rounded-2xl flex items-center justify-between">
                                <div>
                                    <span className="text-[10px] font-bold text-teal-600 uppercase tracking-wider block">Branch Selected</span>
                                    <span className="text-sm font-black text-teal-950">{selBranch?.name || 'Branch'} ({prefix})</span>
                                </div>
                                <div className="text-right">
                                    <span className="text-[10px] font-bold text-teal-600 uppercase tracking-wider block">Next Auto ID Preview</span>
                                    <span className="text-base font-black text-teal-700 font-mono">{previewId}</span>
                                </div>
                            </div>

                            <div>
                                <label className="block text-xs font-black text-slate-700 uppercase tracking-wider mb-2">
                                    Starting Sequence Number *
                                </label>
                                <input
                                    type="number"
                                    required
                                    min="1"
                                    value={customSeqValue}
                                    onChange={(e) => setCustomSeqValue(e.target.value)}
                                    placeholder="e.g. 5001, 6001, 10001, 101"
                                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl text-slate-900 font-black text-lg focus:ring-2 focus:ring-teal-500 focus:bg-white outline-none transition-all"
                                />
                                <p className="text-[11px] font-semibold text-slate-500 mt-2">
                                    Tip: You can set <strong>any</strong> starting sequence number (e.g. 5001 ➔ {prefix}5001, 6001 ➔ {prefix}6001, 10001 ➔ {prefix}10001, 101 ➔ {prefix}101).
                                </p>
                            </div>
                        </form>
                    );
                })()}
            </Modal>

            {/* Save Confirmation Dialog Modal */}
            {showSaveConfirmModal && (
                <Modal
                    isOpen={showSaveConfirmModal}
                    onClose={() => setShowSaveConfirmModal(false)}
                    title="Confirm Save Information"
                    maxWidth="max-w-md"
                >
                    <div className="space-y-5 p-2">
                        <div className="flex items-center gap-4 bg-teal-50/80 p-4 rounded-2xl border border-teal-100">
                            <div className="w-12 h-12 rounded-2xl bg-teal-600 text-white flex items-center justify-center shrink-0 shadow-md shadow-teal-600/20">
                                <MdSave size={24} />
                            </div>
                            <div>
                                <h3 className="font-extrabold text-slate-900 text-base">Save Employee Information</h3>
                                <p className="text-xs text-slate-600 font-medium mt-0.5">
                                    Are you sure you want to save this information?
                                </p>
                            </div>
                        </div>

                        <div className="flex items-center justify-end gap-3 pt-2">
                            <button
                                type="button"
                                onClick={() => setShowSaveConfirmModal(false)}
                                disabled={isSaving}
                                className="px-5 py-2.5 rounded-xl border border-slate-200 text-slate-600 font-bold text-xs hover:bg-slate-50 transition-all cursor-pointer"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                onClick={confirmAndSaveEmployee}
                                disabled={isSaving}
                                className="px-6 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-bold text-xs transition-all shadow-md shadow-teal-600/20 flex items-center gap-2 cursor-pointer active:scale-95"
                            >
                                {isSaving ? (
                                    <>
                                        <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                        <span>Saving...</span>
                                    </>
                                ) : (
                                    <>
                                        <MdCheck size={16} />
                                        <span>Save</span>
                                    </>
                                )}
                            </button>
                        </div>
                    </div>
                </Modal>
            )}
        </div>
    );
};

export default PayrollEmployees;


