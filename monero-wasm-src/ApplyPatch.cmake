function(apply_patch_with_reverse_check target_dir patch_file patch_label)
    # `patch` uses hunk context matching (with fuzz), so it tolerates line shifts
    # better than direct line-number anchored edits across minor upstream updates.
    execute_process(
        COMMAND patch --batch --forward --dry-run -F 3 -p1 -i "${patch_file}"
        WORKING_DIRECTORY "${target_dir}"
        RESULT_VARIABLE PATCH_FWD_DRY_RC
        OUTPUT_QUIET
        ERROR_QUIET
    )
    if(PATCH_FWD_DRY_RC EQUAL 0)
        execute_process(
            COMMAND patch --batch --forward -F 3 -p1 -i "${patch_file}"
            WORKING_DIRECTORY "${target_dir}"
            RESULT_VARIABLE PATCH_APPLY_RC
        )
        if(NOT PATCH_APPLY_RC EQUAL 0)
            message(FATAL_ERROR "Failed to apply ${patch_label}: ${patch_file}")
        endif()
        return()
    endif()

    execute_process(
        COMMAND patch --batch --reverse --dry-run -F 3 -p1 -i "${patch_file}"
        WORKING_DIRECTORY "${target_dir}"
        RESULT_VARIABLE PATCH_REV_DRY_RC
        OUTPUT_QUIET
        ERROR_QUIET
    )
    if(PATCH_REV_DRY_RC EQUAL 0)
        message(STATUS "Patch already applied (${patch_label}): ${patch_file}")
        return()
    endif()

    message(FATAL_ERROR "Patch does not apply cleanly (${patch_label}): ${patch_file}")
endfunction()

if(CMAKE_SCRIPT_MODE_FILE STREQUAL CMAKE_CURRENT_LIST_FILE)
    if(NOT DEFINED PATCH_TARGET_DIR OR NOT DEFINED PATCH_FILE OR NOT DEFINED PATCH_LABEL)
        message(FATAL_ERROR "PATCH_TARGET_DIR, PATCH_FILE and PATCH_LABEL must be provided")
    endif()
    apply_patch_with_reverse_check("${PATCH_TARGET_DIR}" "${PATCH_FILE}" "${PATCH_LABEL}")
endif()
