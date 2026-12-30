-- CreateTable
CREATE TABLE "Company" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "industry" TEXT,
    "website" TEXT,
    "logoUrl" TEXT,
    "address" TEXT,
    "portalAccessCode" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "nextGroupCounter" INTEGER NOT NULL DEFAULT 1,
    "rejectionCooldownMonths" INTEGER NOT NULL DEFAULT 6,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Company_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyGroup" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "groupName" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "counter" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanyGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanySpoc" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "groupId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'spoc',
    "roles" TEXT NOT NULL DEFAULT '["spoc"]',
    "phone" TEXT,
    "alternatePhone" TEXT,
    "designation" TEXT,
    "password" TEXT,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT true,
    "isDeactivated" BOOLEAN NOT NULL DEFAULT false,
    "deactivatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanySpoc_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArchivedCompanySpoc" (
    "id" TEXT NOT NULL,
    "originalId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "groupId" TEXT,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" TEXT NOT NULL DEFAULT 'spoc',
    "roles" TEXT NOT NULL DEFAULT '["spoc"]',
    "phone" TEXT,
    "alternatePhone" TEXT,
    "designation" TEXT,
    "password" TEXT,
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT true,
    "deactivatedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ArchivedCompanySpoc_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyDocument" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'active',
    "expiryDate" TIMESTAMP(3),
    "uploadedById" TEXT NOT NULL,
    "uploadedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanyDocument_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Staff" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "name" TEXT,
    "role" TEXT NOT NULL DEFAULT 'recruiter',
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT false,
    "vendorId" TEXT,
    "vendorIds" TEXT NOT NULL DEFAULT '[]',
    "companyName" TEXT,
    "companyId" TEXT,
    "companyIds" TEXT NOT NULL DEFAULT '[]',
    "recruiterRole" TEXT,
    "phone" TEXT,
    "location" TEXT,
    "isDeactivated" BOOLEAN NOT NULL DEFAULT false,
    "deactivatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Staff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArchivedStaff" (
    "id" TEXT NOT NULL,
    "originalId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "role" TEXT NOT NULL DEFAULT 'recruiter',
    "companyId" TEXT,
    "companyName" TEXT,
    "companyIds" TEXT NOT NULL DEFAULT '[]',
    "phone" TEXT,
    "location" TEXT,
    "deactivatedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ArchivedStaff_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "City" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "state" TEXT,
    "country" TEXT DEFAULT 'India',
    "aliases" TEXT NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "City_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyMaster" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "aliases" TEXT NOT NULL DEFAULT '[]',
    "industry" TEXT,
    "website" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanyMaster_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Candidate" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password" TEXT NOT NULL,
    "name" TEXT,
    "phone" TEXT,
    "pan" TEXT,
    "location" TEXT,
    "cityId" TEXT,
    "employer" TEXT,
    "companyMasterId" TEXT,
    "linkedIn" TEXT,
    "github" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resumeText" TEXT,
    "resumeFileName" TEXT,
    "resumeUrl" TEXT,
    "resumeHash" TEXT,
    "photoUrl" TEXT,
    "skills" TEXT,

    CONSTRAINT "Candidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CandidateExperience" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "duration" TEXT,
    "location" TEXT,
    "description" TEXT,
    "isCurrent" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CandidateExperience_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CandidateEducation" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "institution" TEXT NOT NULL,
    "degree" TEXT NOT NULL,
    "fieldOfStudy" TEXT,
    "year" TEXT,
    "grade" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CandidateEducation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CandidateProject" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "technologies" TEXT NOT NULL DEFAULT '[]',
    "description" TEXT,
    "link" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CandidateProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Interview" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT,
    "jobRole" TEXT NOT NULL,
    "resumeText" TEXT NOT NULL,
    "techStack" TEXT,
    "experienceYears" INTEGER,
    "sampleQuestions" TEXT,
    "chatTranscript" TEXT NOT NULL DEFAULT '[]',
    "videoPath" TEXT,
    "videoTopic" TEXT,
    "videoTranscript" TEXT,
    "videoRounds" TEXT NOT NULL DEFAULT '[]',
    "mcqResults" TEXT NOT NULL DEFAULT '[]',
    "cheatWarnings" INTEGER NOT NULL DEFAULT 0,
    "aiReport" TEXT,
    "questionCount" INTEGER NOT NULL DEFAULT 10,
    "videoQuestionCount" INTEGER NOT NULL DEFAULT 5,
    "proctoringSnapshots" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Interview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InterviewAssignment" (
    "id" TEXT NOT NULL,
    "recruiterId" TEXT NOT NULL,
    "candidateEmail" TEXT NOT NULL,
    "jobRole" TEXT NOT NULL,
    "techStack" TEXT,
    "experienceYears" INTEGER,
    "sampleQuestions" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "interviewId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "scheduledAt" TIMESTAMP(3),
    "durationMinutes" INTEGER,
    "questionCount" INTEGER NOT NULL DEFAULT 10,
    "videoQuestionCount" INTEGER NOT NULL DEFAULT 5,
    "mcqQuestions" TEXT NOT NULL DEFAULT '[]',
    "accessKey" TEXT NOT NULL,
    "settings" TEXT NOT NULL DEFAULT '{}',
    "applicationId" TEXT,

    CONSTRAINT "InterviewAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Job" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "department" TEXT,
    "location" TEXT,
    "jobType" TEXT NOT NULL DEFAULT 'full_time',
    "workMode" TEXT NOT NULL DEFAULT 'onsite',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "pipelineConfig" TEXT NOT NULL DEFAULT '{"stages":["ats_review","shortlist","chat_round","chat_review","video_round","video_review","real_interview","management_round","document_check","closing"]}',
    "description" TEXT NOT NULL,
    "jdFileUrl" TEXT,
    "requiredSkills" TEXT NOT NULL DEFAULT '[]',
    "preferredSkills" TEXT NOT NULL DEFAULT '[]',
    "minExperience" INTEGER,
    "maxExperience" INTEGER,
    "salaryMin" INTEGER,
    "salaryMax" INTEGER,
    "joiningDate" TEXT,
    "industryType" TEXT,
    "numberOfOpenings" INTEGER,
    "educationQualification" TEXT,
    "parsedJD" TEXT,
    "screeningQuestions" TEXT NOT NULL DEFAULT '[]',
    "interviewQuestions" TEXT NOT NULL DEFAULT '[]',
    "questionTaskAssigneeId" TEXT,
    "mcqQuestions" TEXT NOT NULL DEFAULT '[]',
    "interviewSettings" TEXT NOT NULL DEFAULT '{}',
    "createdById" TEXT,
    "companyId" TEXT,
    "groupId" TEXT,
    "vendorId" TEXT,
    "spocId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Job_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JobOption" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "normalizedLabel" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Application" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'applied',
    "pipelineStage" TEXT NOT NULL DEFAULT 'applied',
    "reviewerAssignments" TEXT NOT NULL DEFAULT '[]',
    "meetingLink" TEXT,
    "documentUrls" TEXT NOT NULL DEFAULT '[]',
    "totalExperience" DOUBLE PRECISION,
    "relevantExperience" DOUBLE PRECISION,
    "currentCompany" TEXT,
    "currentCTC" TEXT,
    "expectedCTC" TEXT,
    "noticePeriod" TEXT,
    "workAuthorization" TEXT,
    "currentLocation" TEXT,
    "preferredLocation" TEXT,
    "pan" TEXT,
    "bbId" TEXT,
    "pocName" TEXT,
    "skill" TEXT,
    "isVolumeImport" BOOLEAN NOT NULL DEFAULT false,
    "importBatchId" TEXT,
    "experienceDetails" TEXT NOT NULL DEFAULT '[]',
    "educationDetails" TEXT NOT NULL DEFAULT '[]',
    "projectDetails" TEXT NOT NULL DEFAULT '[]',
    "resumeUrl" TEXT,
    "resumeFileName" TEXT,
    "resumeText" TEXT,
    "resumeHash" TEXT,
    "photoUrl" TEXT,
    "questionnaireAnswers" TEXT NOT NULL DEFAULT '[]',
    "submissionSource" TEXT NOT NULL DEFAULT 'candidate_self',
    "submittedById" TEXT,
    "submittedByName" TEXT,
    "submittedByRole" TEXT,
    "atsScore" DOUBLE PRECISION,
    "atsBreakdown" TEXT,
    "matchedSkills" TEXT NOT NULL DEFAULT '[]',
    "missingSkills" TEXT NOT NULL DEFAULT '[]',
    "aiSummary" TEXT,
    "parsedResume" TEXT,
    "followUpNotes" TEXT NOT NULL DEFAULT '[]',
    "nextFollowUpDate" TIMESTAMP(3),
    "billRate" TEXT,
    "billRateStatus" TEXT,
    "purchaseOrderNo" TEXT,
    "dateOfJoining" TIMESTAMP(3),
    "offerStatus" TEXT,
    "selectionEmailSentAt" TIMESTAMP(3),
    "interviewAssignmentId" TEXT,
    "interviewResults" TEXT,
    "companyRounds" TEXT NOT NULL DEFAULT '[]',
    "companySelectionStatus" TEXT DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "vendorId" TEXT,

    CONSTRAINT "Application_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VoiceScreeningSession" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "approvedById" TEXT,
    "approvedByName" TEXT,
    "approvedByRole" TEXT,
    "phone" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'APPROVED',
    "twilioCallSid" TEXT,
    "twilioSessionSid" TEXT,
    "questions" TEXT NOT NULL DEFAULT '[]',
    "answers" TEXT NOT NULL DEFAULT '[]',
    "transcript" TEXT NOT NULL DEFAULT '[]',
    "processedData" TEXT,
    "summary" TEXT,
    "score" DOUBLE PRECISION,
    "failureReason" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VoiceScreeningSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Note" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "authorId" TEXT,
    "authorName" TEXT,
    "authorRole" TEXT,
    "authorType" TEXT DEFAULT 'staff',
    "companyName" TEXT,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Note_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApplicationChatRead" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "lastReadAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApplicationChatRead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivityLog" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "details" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivityLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MockInterview" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "jobId" TEXT,
    "customJdText" TEXT,
    "jobTitle" TEXT NOT NULL,
    "techStack" TEXT NOT NULL DEFAULT '[]',
    "rounds" TEXT NOT NULL DEFAULT '[]',
    "mcqCount" INTEGER NOT NULL DEFAULT 10,
    "chatCount" INTEGER NOT NULL DEFAULT 5,
    "videoCount" INTEGER NOT NULL DEFAULT 3,
    "mcqQuestions" TEXT NOT NULL DEFAULT '[]',
    "chatQuestions" TEXT NOT NULL DEFAULT '[]',
    "amount" INTEGER NOT NULL DEFAULT 50,
    "paymentStatus" TEXT NOT NULL DEFAULT 'pending',
    "paymentRef" TEXT,
    "interviewId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending_payment',
    "isFreeTrial" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MockInterview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CandidateAICredential" (
    "id" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "encryptedApiKey" TEXT NOT NULL,
    "consent" BOOLEAN NOT NULL DEFAULT true,
    "consentTime" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "termsVersion" TEXT NOT NULL DEFAULT 'v1.0',
    "privacyVersion" TEXT NOT NULL DEFAULT 'v1.0',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "lastValidatedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CandidateAICredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LegalSetting" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL DEFAULT 'LEGAL_VERSIONS',
    "termsVersion" TEXT NOT NULL DEFAULT 'v1.0',
    "privacyVersion" TEXT NOT NULL DEFAULT 'v1.0',
    "termsContent" TEXT,
    "privacyContent" TEXT,
    "updatedByEmail" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LegalSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AILog" (
    "id" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "estimatedCostUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "durationMs" INTEGER,
    "metadata" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AILog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AIConfig" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AIConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Vendor" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contactName" TEXT,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "website" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Vendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VideoRoom" (
    "id" TEXT NOT NULL,
    "roomCode" TEXT NOT NULL,
    "title" TEXT,
    "createdById" TEXT NOT NULL,
    "applicationId" TEXT,
    "candidateName" TEXT,
    "guestToken" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "scheduledAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VideoRoom_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WorkOrder" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "candidateId" TEXT NOT NULL,
    "rateCard" TEXT NOT NULL DEFAULT '{}',
    "agreementUrl" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "notes" TEXT,
    "createdById" TEXT NOT NULL,
    "signedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WorkOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientFeedback" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "conductedBy" TEXT,
    "scheduledAt" TIMESTAMP(3),
    "conductedAt" TIMESTAMP(3),
    "techRatings" TEXT NOT NULL DEFAULT '{}',
    "attitudeScore" INTEGER,
    "communicationScore" INTEGER,
    "overallRating" INTEGER,
    "decision" TEXT,
    "rejectionReason" TEXT,
    "additionalNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientSubmission" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "dateSentToClient" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "interviewRounds" TEXT NOT NULL DEFAULT '[]',
    "interviewStatus" TEXT,
    "interviewDate" TIMESTAMP(3),
    "finalStatus" TEXT,
    "joiningDate" TIMESTAMP(3),
    "offeredCTC" TEXT,
    "dailyRate" TEXT,
    "remarks" TEXT,
    "followUpDate" TIMESTAMP(3),
    "submittedById" TEXT,
    "managedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VectorChunk" (
    "id" TEXT NOT NULL,
    "interviewId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "embedding" TEXT NOT NULL,
    "chunkIndex" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VectorChunk_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Role" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RolePermission" (
    "id" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "moduleKey" TEXT NOT NULL,
    "accessLevel" TEXT NOT NULL DEFAULT 'none',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Company_portalAccessCode_key" ON "Company"("portalAccessCode");

-- CreateIndex
CREATE UNIQUE INDEX "CompanyGroup_groupName_key" ON "CompanyGroup"("groupName");

-- CreateIndex
CREATE UNIQUE INDEX "CompanyGroup_groupId_key" ON "CompanyGroup"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "Staff_email_key" ON "Staff"("email");

-- CreateIndex
CREATE UNIQUE INDEX "City_name_key" ON "City"("name");

-- CreateIndex
CREATE UNIQUE INDEX "CompanyMaster_name_key" ON "CompanyMaster"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Candidate_email_key" ON "Candidate"("email");

-- CreateIndex
CREATE INDEX "CandidateExperience_candidateId_idx" ON "CandidateExperience"("candidateId");

-- CreateIndex
CREATE INDEX "CandidateEducation_candidateId_idx" ON "CandidateEducation"("candidateId");

-- CreateIndex
CREATE INDEX "CandidateProject_candidateId_idx" ON "CandidateProject"("candidateId");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewAssignment_interviewId_key" ON "InterviewAssignment"("interviewId");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewAssignment_accessKey_key" ON "InterviewAssignment"("accessKey");

-- CreateIndex
CREATE UNIQUE INDEX "InterviewAssignment_applicationId_key" ON "InterviewAssignment"("applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "JobOption_type_normalizedLabel_key" ON "JobOption"("type", "normalizedLabel");

-- CreateIndex
CREATE UNIQUE INDEX "VoiceScreeningSession_twilioCallSid_key" ON "VoiceScreeningSession"("twilioCallSid");

-- CreateIndex
CREATE INDEX "VoiceScreeningSession_applicationId_createdAt_idx" ON "VoiceScreeningSession"("applicationId", "createdAt");

-- CreateIndex
CREATE INDEX "VoiceScreeningSession_status_idx" ON "VoiceScreeningSession"("status");

-- CreateIndex
CREATE INDEX "ApplicationChatRead_userId_idx" ON "ApplicationChatRead"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ApplicationChatRead_applicationId_userId_key" ON "ApplicationChatRead"("applicationId", "userId");

-- CreateIndex
CREATE INDEX "Notification_userId_status_idx" ON "Notification"("userId", "status");

-- CreateIndex
CREATE INDEX "CandidateAICredential_candidateId_isActive_idx" ON "CandidateAICredential"("candidateId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "LegalSetting_key_key" ON "LegalSetting"("key");

-- CreateIndex
CREATE UNIQUE INDEX "AIConfig_key_key" ON "AIConfig"("key");

-- CreateIndex
CREATE UNIQUE INDEX "Vendor_email_key" ON "Vendor"("email");

-- CreateIndex
CREATE UNIQUE INDEX "VideoRoom_roomCode_key" ON "VideoRoom"("roomCode");

-- CreateIndex
CREATE UNIQUE INDEX "VideoRoom_guestToken_key" ON "VideoRoom"("guestToken");

-- CreateIndex
CREATE UNIQUE INDEX "WorkOrder_applicationId_key" ON "WorkOrder"("applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientFeedback_applicationId_key" ON "ClientFeedback"("applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientSubmission_applicationId_key" ON "ClientSubmission"("applicationId");

-- CreateIndex
CREATE INDEX "VectorChunk_interviewId_idx" ON "VectorChunk"("interviewId");

-- CreateIndex
CREATE UNIQUE INDEX "Role_key_key" ON "Role"("key");

-- CreateIndex
CREATE UNIQUE INDEX "RolePermission_roleId_moduleKey_key" ON "RolePermission"("roleId", "moduleKey");

-- AddForeignKey
ALTER TABLE "CompanyGroup" ADD CONSTRAINT "CompanyGroup_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanySpoc" ADD CONSTRAINT "CompanySpoc_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanySpoc" ADD CONSTRAINT "CompanySpoc_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "CompanyGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompanyDocument" ADD CONSTRAINT "CompanyDocument_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Staff" ADD CONSTRAINT "Staff_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Candidate" ADD CONSTRAINT "Candidate_cityId_fkey" FOREIGN KEY ("cityId") REFERENCES "City"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Candidate" ADD CONSTRAINT "Candidate_companyMasterId_fkey" FOREIGN KEY ("companyMasterId") REFERENCES "CompanyMaster"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateExperience" ADD CONSTRAINT "CandidateExperience_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateEducation" ADD CONSTRAINT "CandidateEducation_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateProject" ADD CONSTRAINT "CandidateProject_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Interview" ADD CONSTRAINT "Interview_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewAssignment" ADD CONSTRAINT "InterviewAssignment_recruiterId_fkey" FOREIGN KEY ("recruiterId") REFERENCES "Staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InterviewAssignment" ADD CONSTRAINT "InterviewAssignment_interviewId_fkey" FOREIGN KEY ("interviewId") REFERENCES "Interview"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "CompanyGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Job" ADD CONSTRAINT "Job_spocId_fkey" FOREIGN KEY ("spocId") REFERENCES "CompanySpoc"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoiceScreeningSession" ADD CONSTRAINT "VoiceScreeningSession_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Note" ADD CONSTRAINT "Note_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApplicationChatRead" ADD CONSTRAINT "ApplicationChatRead_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CandidateAICredential" ADD CONSTRAINT "CandidateAICredential_candidateId_fkey" FOREIGN KEY ("candidateId") REFERENCES "Candidate"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WorkOrder" ADD CONSTRAINT "WorkOrder_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientFeedback" ADD CONSTRAINT "ClientFeedback_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientSubmission" ADD CONSTRAINT "ClientSubmission_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientSubmission" ADD CONSTRAINT "ClientSubmission_submittedById_fkey" FOREIGN KEY ("submittedById") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientSubmission" ADD CONSTRAINT "ClientSubmission_managedById_fkey" FOREIGN KEY ("managedById") REFERENCES "Staff"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

