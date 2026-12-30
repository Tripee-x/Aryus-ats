// Each group contributes its responsibilities to every member, merging repeated roles.
const groups = [
    ['3DEXPERIENCE ENOVIA PLM', 'product lifecycle management, BOM, change workflows, implementation and architecture', ['PLM Consultant', 'ENOVIA Consultant', 'PLM Architect']],
    ['CATIA 3DX', 'mechanical product design, assemblies, surfaces, drawings and CAD modeling', ['CATIA Engineer', 'CAD Engineer', 'Product Designer']],
    ['ENOVIA PLM', 'requirements gathering, business process analysis, functional configuration and user acceptance', ['PLM Functional Consultant', 'PLM Business Analyst']],
    ['3DX ENOVIA', 'Java customization, REST SOAP APIs, XML JSON SQL, platform extension and technical architecture', ['PLM Technical Consultant', 'PLM Architect']],
    ['CATIA ENOVIA 3DX', 'engineering processes, CAD data management and product lifecycle consulting', ['Engineering Consultant', 'Product Lifecycle Consultant']],
    ['DELMIA', 'manufacturing process planning, production simulation, work instructions and factory engineering', ['Manufacturing Engineer', 'Process Engineer', 'DELMIA Consultant']],
    ['DELMIA Apriso', 'manufacturing execution systems MES, shop floor workflows, production tracking and solution architecture', ['MES Consultant', 'Apriso Consultant', 'MES Architect']],
    ['DELMIA MES', 'manufacturing software development, shop floor integration and production systems', ['MES Developer', 'Manufacturing Systems Consultant']],
    ['DELMIA Quintiq', 'supply chain planning, optimization, resource scheduling and capacity analysis', ['Planning Consultant', 'Scheduling Analyst']],
    ['SIMULIA Abaqus', 'finite element analysis FEA CAE, meshing, structural simulation and stress analysis', ['CAE Engineer', 'FEA Engineer', 'Simulation Engineer']],
    ['SIMULIA CAE', 'multiphysics modeling, simulation methods, virtual validation and digital twins', ['Simulation Specialist', 'Digital Twin Engineer']],
    ['CATIA Systems MBSE', 'model based systems engineering, SysML, system behavior and requirements traceability', ['Systems Engineer', 'MBSE Consultant']],
    ['Reqtify MBSE', 'requirements management, traceability, systems architecture and verification', ['Requirements Engineer', 'Systems Architect']],
    ['CATIA Systems ControlBuild', 'control logic, automation, embedded systems modeling and validation', ['Controls Engineer', 'Systems Engineer']],
    ['3DX DELMIA', 'digital manufacturing transformation, factory planning and virtual production', ['Digital Manufacturing Consultant']],
    ['3DX CATIA ENOVIA', '3DEXPERIENCE implementation, collaborative engineering and platform configuration', ['3DEXPERIENCE Consultant']],
    ['PLM MES ENOVIA DELMIA', 'EBOM MBOM, engineering to manufacturing integration, shop floor connectivity and APIs', ['PLM-MES Consultant', 'Integration Architect']],
    ['PLM ERP', 'enterprise integration architecture, master data synchronization and ERP interfaces', ['Enterprise Architect', 'Integration Architect']],
    ['PLM Migration', 'legacy PLM data migration, ETL, mapping, validation and migration leadership', ['PLM Migration Consultant', 'Data Migration Lead']],
    ['3DX Platform', '3DEXPERIENCE platform design, deployment, configuration and solution architecture', ['3DEXPERIENCE Consultant', 'Platform Architect']],
    ['3DX Infrastructure', '3DEXPERIENCE administration, installation, upgrades, monitoring and infrastructure operations', ['3DX Administrator', 'Infrastructure Consultant']],
    ['CATIA CAA C++', 'CAD software development, CAA extensions, C++ programming and CATIA customization', ['CATIA Developer', 'CAD Software Engineer']],
    ['CATIA EKL', 'engineering knowledge language, design automation, parametric rules and templates', ['CATIA Automation Engineer']],
    ['DELMIA Manufacturing', 'industrial engineering, production optimization, line balancing and manufacturing consulting', ['Industrial Engineer', 'Manufacturing Consultant']],
    ['SIMULIA Automotive', 'automotive CAE, fatigue, durability, finite element analysis and vehicle validation', ['CAE Analyst', 'Durability Engineer']],
    ['SIMULIA Aerospace', 'aircraft structural analysis, stress, composites and simulation certification support', ['Structural Analyst', 'Simulation Engineer']],
    ['3DX Automotive PLM', 'automotive product lifecycle implementation, vehicle programs and engineering change', ['Automotive PLM Consultant']],
    ['3DX Aerospace PLM', 'aerospace product lifecycle implementation, configuration management and aircraft programs', ['Aerospace PLM Consultant']],
    ['Engineering Transformation', 'engineering transformation strategy, digital thread and cross portfolio implementation', ['Engineering Transformation Consultant']],
    ['CAD CAM Engineering', 'computer aided design and manufacturing, product engineering, machining and CNC', ['CAD/CAM Engineer', 'Product Engineer']],
];

function normalizeRole(value) {
    return value.trim().replace(/^(?:(?:sr\.?|senior|jr\.?|junior)\s+)+/i, '')
        .replace(/\bJava (?:Software (?:Developer|Engineer)|Programmer)\b/ig, 'Java Developer')
        .replace(/\s+/g, ' ').trim();
}
const nameKey = value => normalizeRole(value).toLowerCase();
const roles = new Map();
for (const [technology, responsibilities, names] of groups) {
    for (const name of names) {
        const role = roles.get(name) || { name, description: '', terms: [] };
        role.description += `${name} specializing in ${technology}. Responsibilities and domain skills: ${responsibilities}. `;
        role.terms = [...new Set([...role.terms, ...technology.toLowerCase().split(' ')])];
        roles.set(name, role);
    }
}
module.exports = { taxonomy: [...roles.values()], normalizeRole, nameKey };
