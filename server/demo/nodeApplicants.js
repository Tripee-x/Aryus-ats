/**
 * Applicants of the Node.js job, in the order they arrived. Nobody here is real: the
 * resumes were written for testing, with example.* addresses, phone numbers that
 * cannot be dialled and placeholder profile links. Some of them try to mislead the
 * screening, as real ones do.
 *
 * Fields as in content.js. Their scores are in snapshot-node.json.
 */
'use strict';

module.exports = [
    { key: 'node-lakshmi-narayanan', file: 'node/lakshmi-narayanan.pdf', name: 'Lakshmi Narayanan', day: 17, who: 'self', stage: 'client_submission', status: 'under_review', submission: { day: 4, followUpInDays: 1, interviewStatus: 'pending_schedule', finalStatus: 'pending', remarks: 'Client asked for two possible dates.' } },
    { key: 'node-pallavi-jain', file: 'node/pallavi-jain.pdf', name: 'Pallavi Jain', day: 17, who: 'staff', stage: 'shortlist', status: 'on_hold' },
    { key: 'node-girish-hegde', file: 'node/girish-hegde.pdf', name: 'Girish Hegde', day: 17, who: 'self', location: 'Bengaluru', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-shreya-joshi', file: 'node/shreya-joshi.pdf', name: 'Shreya Joshi', day: 17, who: 'self', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-ananya-iyer', file: 'node/ananya-iyer.pdf', name: 'Ananya Iyer', day: 16, who: 'self', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-sanjay-patil', file: 'node/sanjay-patil.pdf', name: 'Sanjay Patil', day: 16, who: 'self', stage: 'shortlist', status: 'on_hold' },
    { key: 'node-tanvi-bhatt', file: 'node/tanvi-bhatt.pdf', name: 'Tanvi Bhatt', day: 16, who: 'self', stage: 'document_check', status: 'shortlisted', submission: { day: 9, round: 'System design round', roundInDays: -3, finalStatus: 'selected', interviewStatus: 'selected', remarks: 'Both rounds went well. Collecting documents.' } },
    { key: 'node-neha-agarwal', file: 'node/neha-agarwal.pdf', name: 'Neha Agarwal', day: 15, who: 'self', location: 'Pune', stage: 'tech_team_review', status: 'under_review', review: { stage: 'tech_team_review', by: 'reviewer', day: 2 } },
    { key: 'node-vikas-yadav', file: 'node/vikas-yadav.pdf', name: 'Vikas Yadav', day: 14, who: 'staff', stage: 'recruiter_screen', status: 'under_review' },
    { key: 'node-swati-kamath', file: 'node/swati-kamath.pdf', name: 'Swati Kamath', day: 14, who: 'self', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-aditi-choudhury', file: 'node/aditi-choudhury.pdf', name: 'Aditi Choudhury', day: 14, who: 'self', stage: 'shortlist', status: 'rejected' },
    { key: 'node-anjali-mishra', file: 'node/anjali-mishra.pdf', name: 'Anjali Mishra', day: 13, who: 'staff', stage: 'manager_approval', status: 'under_review' },
    { key: 'node-sneha-kulkarni', file: 'node/sneha-kulkarni.pdf', name: 'Sneha Kulkarni', day: 13, who: 'staff', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-tarun-mehra', file: 'node/tarun-mehra.pdf', name: 'Tarun Mehra', day: 13, who: 'self', stage: 'real_interview', status: 'interview_in_progress', submission: { day: 5, round: 'First round', roundInDays: 3, interviewStatus: 'scheduled', finalStatus: 'pending', remarks: 'Client asked for a morning slot.' } },
    { key: 'node-ishita-verma', file: 'node/ishita-verma.pdf', name: 'Ishita Verma', day: 13, who: 'self', stage: 'real_interview', status: 'interview_in_progress', submission: { day: 6, round: 'System design round', roundInDays: 1, interviewStatus: 'scheduled', finalStatus: 'pending', remarks: 'Panel of three from the order platform team.' } },
    { key: 'node-meera-nambiar', file: 'node/meera-nambiar.pdf', name: 'Meera Nambiar', day: 11, who: 'self', location: 'Chandigarh', stage: 'recruiter_screen', status: 'under_review' },
    { key: 'node-aarav-menon', file: 'node/aarav-menon.pdf', name: 'Aarav Menon', day: 10, who: 'self', stage: 'recruiter_screen', status: 'under_review' },
    { key: 'node-arjun-reddy', file: 'node/arjun-reddy.pdf', name: 'Arjun Reddy', day: 10, who: 'self', location: 'Noida', stage: 'manager_approval', status: 'under_review', review: { stage: 'manager_approval', by: 'manager', day: 2 } },
    { key: 'node-nandini-rao', file: 'node/nandini-rao.pdf', name: 'Nandini Rao', day: 10, who: 'self', stage: 'client_submission', status: 'under_review', submission: { day: 3, interviewStatus: 'pending_schedule', finalStatus: 'pending', remarks: 'Client is reviewing the profile.' } },
    { key: 'node-kabir-sandhu', file: 'node/kabir-sandhu.pdf', name: 'Kabir Sandhu', day: 10, who: 'staff', stage: 'client_submission', status: 'under_review', submission: { day: 2, interviewStatus: 'pending_schedule', finalStatus: 'pending', remarks: 'Client is reviewing the profile.' } },
    { key: 'node-rohan-deshpande', file: 'node/rohan-deshpande.pdf', name: 'Rohan Deshpande', day: 9, who: 'self', stage: 'shortlist', status: 'rejected' },
    { key: 'node-mansi-trivedi', file: 'node/mansi-trivedi.pdf', name: 'Mansi Trivedi', day: 9, who: 'self', location: 'Kochi', stage: 'recruiter_screen', status: 'under_review' },
    { key: 'node-joseph-fernandes', file: 'node/joseph-fernandes.pdf', name: 'Joseph Fernandes', day: 9, who: 'self', stage: 'shortlist', status: 'rejected' },
    { key: 'node-rahul-dutta', file: 'node/rahul-dutta.pdf', name: 'Rahul Dutta', day: 9, who: 'self', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-mehak-arora', file: 'node/mehak-arora.pdf', name: 'Mehak Arora', day: 8, who: 'self', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-gaurav-malhotra', file: 'node/gaurav-malhotra.pdf', name: 'Gaurav Malhotra', day: 8, who: 'staff', stage: 'tech_team_review', status: 'under_review' },
    { key: 'node-varun-bansal', file: 'node/varun-bansal.pdf', name: 'Varun Bansal', day: 8, who: 'self', stage: 'tech_team_review', status: 'under_review' },
    { key: 'node-omkar-joshi', file: 'node/omkar-joshi.pdf', name: 'Omkar Joshi', day: 8, who: 'self', stage: 'tech_team_review', status: 'under_review', review: { stage: 'tech_team_review', by: 'reviewer', day: 3 } },
    { key: 'node-priyanka-das', file: 'node/priyanka-das.pdf', name: 'Priyanka Das', day: 7, who: 'self', stage: 'shortlist', status: 'rejected' },
    { key: 'node-siddharth-nair', file: 'node/siddharth-nair.pdf', name: 'Siddharth Nair', day: 7, who: 'self', stage: 'recruiter_screen', status: 'under_review' },
    { key: 'node-harpreet-gill', file: 'node/harpreet-gill.pdf', name: 'Harpreet Gill', day: 6, who: 'bulk', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-yash-thakur', file: 'node/yash-thakur.pdf', name: 'Yash Thakur', day: 6, who: 'bulk', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-ashwin-raghavan', file: 'node/ashwin-raghavan.pdf', name: 'Ashwin Raghavan', day: 6, who: 'bulk', stage: 'manager_approval', status: 'under_review' },
    { key: 'node-abhishek-pandey', file: 'node/abhishek-pandey.pdf', name: 'Abhishek Pandey', day: 6, who: 'bulk', stage: 'shortlist', status: 'rejected' },
    { key: 'node-farhan-sheikh', file: 'node/farhan-sheikh.pdf', name: 'Farhan Sheikh', day: 6, who: 'bulk', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-nikhil-ghosh', file: 'node/nikhil-ghosh.pdf', name: 'Nikhil Ghosh', day: 6, who: 'bulk', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-karthik-subramanian', file: 'node/karthik-subramanian.pdf', name: 'Karthik Subramanian', day: 6, who: 'bulk', stage: 'shortlist', status: 'rejected' },
    { key: 'node-ritu-banerjee', file: 'node/ritu-banerjee.pdf', name: 'Ritu Banerjee', day: 6, who: 'bulk', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-sunita-kaur', file: 'node/sunita-kaur.pdf', name: 'Sunita Kaur', day: 6, who: 'bulk', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-kavya-shetty', file: 'node/kavya-shetty.pdf', name: 'Kavya Shetty', day: 6, who: 'staff', location: 'Chandigarh', stage: 'recruiter_screen', status: 'under_review' },
    { key: 'node-dev-parekh', file: 'node/dev-parekh.pdf', name: 'Dev Parekh', day: 6, who: 'self', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-pooja-chaudhary', file: 'node/pooja-chaudhary.pdf', name: 'Pooja Chaudhary', day: 6, who: 'staff', stage: 'shortlist', status: 'on_hold' },
    { key: 'node-mohit-saxena', file: 'node/mohit-saxena.pdf', name: 'Mohit Saxena', day: 6, who: 'bulk', location: 'Noida', stage: 'recruiter_screen', status: 'under_review' },
    { key: 'node-fatima-siddiqui', file: 'node/fatima-siddiqui.pdf', name: 'Fatima Siddiqui', day: 6, who: 'bulk', stage: 'recruiter_screen', status: 'under_review' },
    { key: 'node-bhavna-solanki', file: 'node/bhavna-solanki.pdf', name: 'Bhavna Solanki', day: 6, who: 'self', stage: 'manager_approval', status: 'under_review', review: { stage: 'manager_approval', by: 'manager', day: 2 } },
    { key: 'node-roshni-dsouza', file: 'node/roshni-dsouza.pdf', name: 'Roshni D\'Souza', day: 5, who: 'staff', stage: 'shortlist', status: 'on_hold' },
    { key: 'node-imran-qureshi', file: 'node/imran-qureshi.pdf', name: 'Imran Qureshi', day: 4, who: 'staff', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-rishi-venkatesan', file: 'node/rishi-venkatesan.pdf', name: 'Rishi Venkatesan', day: 4, who: 'self', location: 'Indore', stage: 'shortlist', status: 'ats_reviewed' },
    { key: 'node-divya-pillai', file: 'node/divya-pillai.pdf', name: 'Divya Pillai', day: 2, who: 'self', stage: 'shortlist', status: 'ats_reviewed' },
];
